// Phase 1, step 10 of the app.js decomposition (CLAUDE.md) - the fifth
// view migrated out of app/crm/legacy-app.js, and the first that writes
// to the server.
//
// Input-handling shape: props with callbacks, same as every migrated
// interactive view since step 8. `rows` is computed by
// exceptions-selectors.ts's computeExceptionRows() and onReview is
// supplied by app/crm/CrmApp.tsx, the only place (besides legacy-app.js
// itself) allowed to touch `state` for a React-hosted view.
//
// onReview is the new thing this step introduces: unlike Sync's/Samples'
// callbacks, it isn't a simple client-side mutation - CrmApp.tsx's
// implementation mirrors the removed legacy [data-review] handler's full
// body exactly (state.reviewed.add(key), persist to localStorage, POST
// kind: "reviewedException" to /api/shared-state, then the shell/view
// refresh - see that file's own header for why it's render(), not just
// notifyViewChanged()). This component only needs to know it's a callback
// taking the review key - everything about what reviewing actually DOES
// stays out of the presentational layer, same separation every other
// migrated view already draws.
//
// data-review stays in the markup as an inert attribute (same markup, per
// the task, and the exact key format - mailingId::subscriberId::reason::
// shipDate - existing overrides on the server depend on staying stable)
// even though onClick now does the actual wiring, replacing legacy's
// post-render viewMount.querySelectorAll('[data-review]') binding
// (removed from legacy-app.js by this same change).
//
// Text interpolation is JSX's own automatic escaping, replacing legacy's
// explicit escapeHtml() calls - same protection, no manual call needed
// (see Automation.tsx's own header for the same note).

import SmartsheetOrder from "./SmartsheetOrder";
import { formatDate } from "@/lib/domain/format";
import { batchDatesForOrder } from "@/lib/domain/batch-dates";
import { exceptionReviewKey } from "@/lib/domain/keys";
import type { DatasetException } from "@/lib/domain/dataset";
import type { BatchPhotoReviewState } from "@/lib/client/batch-mailing-photos";
import { POSTCARD_SENDERS, withCheckoutMailingAddress, type SquarespaceImportInput, type SquarespaceOrderReviewState } from "@/lib/domain/squarespace-preview";

export interface ExceptionsProps {
  rows: DatasetException[];
  workflow?: "new-orders" | "decisions";
  onReview: (key: string) => void;
  onCustomerClick: (subscriberId: string) => void;
  photoReviews?: BatchPhotoReviewState | null;
  onConfirmPhotoReview?: (reviewId: number, mailingId: string) => Promise<void>;
  onDeletePhotoReview?: (reviewId: number) => Promise<void>;
  squarespaceReviews?: SquarespaceOrderReviewState | null;
  onImportSquarespaceReview?: (reviewId: number, input: SquarespaceImportInput, options: { preview?: boolean; expected?: string; firstShipDate?: string; existingLetterNumber?: number }) => Promise<import("@/lib/client/squarespace-preview").SquarespaceImportPreview | void>;
  onIgnoreSquarespaceReview?: (reviewId: number) => Promise<void>;
  today?: string;
}

export default function Exceptions({ rows, workflow, onReview, onCustomerClick, photoReviews = null, onConfirmPhotoReview = async () => {}, onDeletePhotoReview = async () => {}, squarespaceReviews = null, onImportSquarespaceReview = async () => {}, onIgnoreSquarespaceReview = async () => {}, today = "" }: ExceptionsProps) {
  const newOrders = workflow === "new-orders";
  const orderState = workflow && squarespaceReviews ? {
    ...squarespaceReviews,
    reviews: squarespaceReviews.reviews.filter(({ order }) => !order.existing && newOrders === (order.paymentState === "PAID" && !order.warnings.length && !order.renewalNeedsMatch)),
  } : squarespaceReviews;
  return (
    <section className="data-panel" aria-label={newOrders ? "New Orders" : "Exceptions"}>
      <div className="panel-head">
        <div>
          <h3>{newOrders ? "New Orders" : workflow ? "Needs a Decision" : "Needs Review"}</h3>
          <p>{newOrders ? "Review paid orders and preview the exact mailings before applying." : "High-risk problems must be checked before anything is mailed."}</p>
        </div>
        <span className="panel-count">{newOrders ? orderState?.reviews.length ?? 0 : rows.length + (workflow ? orderState?.reviews.length ?? 0 : 0)} open</span>
      </div>
      {!newOrders && <BatchPhotoReviews state={photoReviews} onConfirm={onConfirmPhotoReview} onDelete={onDeletePhotoReview} today={today} />}
      {newOrders && <SmartsheetOrder />}
      <SquarespaceReviews state={orderState} onImport={onImportSquarespaceReview} onIgnore={onIgnoreSquarespaceReview} onCustomerClick={onCustomerClick} />
      {!newOrders && <div className="exception-list">
        {rows.length ? (
          rows.map((item) => <ExceptionRow item={item} onReview={onReview} onCustomerClick={onCustomerClick} key={exceptionReviewKey(item)} />)
        ) : (
          <div className="empty-state">Nothing matches this search. Nicely suspicious.</div>
        )}
      </div>}
      {newOrders && !orderState?.reviews.length && <p className="empty-state">{orderState?.loading ? "Loading orders…" : "No paid orders ready for review."}</p>}
    </section>
  );
}

function SquarespaceReviews({ state, onImport, onIgnore, onCustomerClick }: { state: SquarespaceOrderReviewState | null; onImport: NonNullable<ExceptionsProps["onImportSquarespaceReview"]>; onIgnore: NonNullable<ExceptionsProps["onIgnoreSquarespaceReview"]>; onCustomerClick: ExceptionsProps["onCustomerClick"] }) {
  if (state?.failed) return <p className="empty-state">Could not load Squarespace reviews.</p>;
  if (!state?.reviews.length) return null;
  return <section className="photo-review-section" aria-label="Squarespace orders needing review">
    <div className="panel-head"><h3>Squarespace Orders</h3><span className="panel-count">{state.reviews.length} open</span></div>
    <div className="order-review-queue">{state.reviews.map(({ id, order: stagedOrder }) => {
      const order = withCheckoutMailingAddress(stagedOrder);
      const orderDate = order.createdOn.slice(0, 10);
      const standardStart = order.character === "Birthday Postcard" ? order.postcardMailDate || "" : !order.subscriberId && /^\d{4}-\d{2}-\d{2}$/.test(orderDate) && Number.isFinite(Date.parse(orderDate))
        ? batchDatesForOrder(orderDate, 1)[0] : "";
      return <details className="order-review-item" name="squarespace-review" key={id}>
      <summary className="order-review-summary">
        <span><strong>{order.recipientName || order.customerName}</strong><small>#{order.orderNumber}</small></span>
        <span>{order.character} · {order.plan}{order.postcardSender ? " · From " + order.postcardSender : ""}</span>
        <span data-first-mailing>{order.existing ? "Already in CRM" : order.renewalProgress
          ? <><strong>Next letters {order.renewalProgress.lastScheduledLetter + 1}–{order.renewalProgress.lastScheduledLetter + 2}</strong><small>{order.renewalProgress.lastMailedLetter ? `Last mailed: Letter ${order.renewalProgress.lastMailedLetter}` : "No mailed letter recorded"}</small></>
          : order.renewalNeedsMatch ? "Check mailing history" : standardStart ? `Proposed ${formatDate(standardStart)}` : "Preview for date"}</span>
        <span className={order.warnings.length ? "order-review-warning" : ""}>{order.warnings[0] || "Ready to review"}{order.warnings.length > 1 ? ` +${order.warnings.length - 1}` : ""}</span>
      </summary>
      <form className="squarespace-order-card order-review-form" onSubmit={async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const values = Object.fromEntries(new FormData(form)) as Record<string, string>;
      const error = form.querySelector("[data-squarespace-import-error]");
      const submit = form.querySelector('button[type="submit"]') as HTMLButtonElement | null;
      const output = form.querySelector("[data-import-preview]");
      const expected = form.dataset.importConfirmation;
      const fingerprint = JSON.stringify(values);
      const apply = !!expected && form.dataset.previewInputs === fingerprint;
      if (submit) submit.disabled = true;
      if (error) error.textContent = "";
      try {
        const result = await onImport(id, values as unknown as SquarespaceImportInput, { preview: !apply, expected: apply ? expected : undefined, firstShipDate: values.firstShipDate || undefined, existingLetterNumber: values.existingLetterNumber ? Number(values.existingLetterNumber) : undefined });
        if (!apply && result && JSON.stringify(Object.fromEntries(new FormData(form))) === fingerprint) {
          form.dataset.importConfirmation = result.confirmation;
          form.dataset.previewInputs = fingerprint;
          if (output && result.existingMailing) {
            const existing = result.existingMailing;
            output.textContent = "Count existing Letter " + existing.letterNumber + " · " + formatDate(existing.scheduledDate) + "\nAdd Letter " + result.firstLetter + " · " + formatDate(result.dates[0]);
          } else if (output && result.postcardSender) {
            output.textContent = "Birthday postcard from " + result.postcardSender + " · " + formatDate(result.dates[0]);
          } else if (output) output.textContent = `${result.dates.length} mailings · ${result.subscriptionId ? "Existing subscription" : "New subscription"}\n${result.dates.map((date, index) => `Letter ${result.firstLetter + index} · ${formatDate(date)}`).join("\n")}`;
          if (submit) submit.textContent = result.subscriptionId ? "Apply renewal" : "Import order";
        }
      } catch (caught) {
        delete form.dataset.importConfirmation;
        if (submit) submit.textContent = "Preview mailings";
        if (output) output.textContent = "";
        if (error) error.textContent = caught instanceof Error ? caught.message : "Could not import this order.";
      } finally { if (submit) submit.disabled = false; }
    }} onChange={(event) => {
      const form = event.currentTarget;
      delete form.dataset.importConfirmation;
      const output = form.querySelector("[data-import-preview]");
      const submit = form.querySelector('button[type="submit"]');
      if (output) output.textContent = "";
      if (submit) submit.textContent = "Preview mailings";
    }}>
      {!!order.warnings.length && <div className="squarespace-warnings">{order.warnings.join(" · ")}</div>}
      {order.renewalNeedsMatch && <div className="squarespace-warnings">This buyer is already in the CRM. Check the recipient’s mailing history before importing.</div>}
      <fieldset className="order-review-fields"><legend>Customer</legend>
      <label>Customer name<input name="customerName" defaultValue={order.customerName === "Missing name" ? "" : order.customerName} required /></label>
      <label>Email<input name="email" type="email" defaultValue={order.customerEmail} required /></label>
      {order.subscriberId && <div className="order-review-wide"><button type="button" className="link-button recipient-profile-link" onClick={() => onCustomerClick(order.subscriberId!)}>Open existing customer profile</button></div>}
      </fieldset>
      <fieldset className="order-review-fields"><legend>Mailing address</legend>
      <label>Recipient<input name="recipientName" defaultValue={order.recipientName} required /></label>
      <label>Address<input name="addressLine1" defaultValue={order.addressLine1 || order.shippingAddress} required /></label>
      <label>Address line 2<input name="addressLine2" defaultValue={order.addressLine2 || ""} /></label>
      <label>City<input name="city" defaultValue={order.city || ""} /></label>
      <label>State<input name="addressState" defaultValue={order.addressState || ""} /></label>
      <label>ZIP<input name="postalCode" defaultValue={order.postalCode || ""} /></label>
      </fieldset>
      <fieldset className="order-review-fields"><legend>{order.renewalProgress ? "Paid renewal" : order.renewalNeedsMatch ? "Confirm subscription history" : "New order"}</legend>
      <label>Character<select name="character" defaultValue={order.character}>{["Marley", "Old Marley", "Gazette", "North Pole", "Ringo", "Oliver", "Harper", "Penelope", "Marigold", "Seraphine", "Legends", "Teacup Series", "Birthday Postcard"].map((value) => <option key={value}>{value}</option>)}</select></label>
      <label>Plan<select name="plan" defaultValue={order.plan}>{["Month-to-month", "6-month", "12-month", "One-time"].map((value) => <option key={value}>{value}</option>)}</select></label>
      {order.plan === "Month-to-month" && order.renewalProgress && <label>Count an existing letter<input name="existingLetterNumber" type="number" min={1} step={1} /><small>Optional. Enter the latest scheduled letter if this renewal pays for it.</small></label>}
      {order.character !== "Birthday Postcard" && <label>First mailing date<input name="firstShipDate" type="date" min={orderDate} /><small>Optional. Later letters follow the regular batch schedule.</small></label>}
      {order.character === "Birthday Postcard" && <label>Postcard from<select name="postcardSender" defaultValue={order.postcardSender || ""} required><option value="">Choose a character</option>{POSTCARD_SENDERS.map((sender) => <option key={sender}>{sender}</option>)}</select></label>}
      {order.character === "Birthday Postcard" && <label>Child&apos;s birthday<input name="birthdayDate" type="date" defaultValue={order.birthdayDate || ""} required /></label>}
      {order.character === "Birthday Postcard" && <label>Postcard mailing date<input name="postcardMailDate" type="date" min={orderDate} defaultValue={order.postcardMailDate || ""} /><small>Defaults to seven days before the upcoming birthday.</small></label>}
      </fieldset>
      {order.character === "North Pole" && <fieldset className="north-pole-review-fields"><legend>North Pole personalization</legend><label>Child&apos;s first name for letter salutation<input name="childFirstName" defaultValue={order.childFirstName || ""} required /></label><label>Preferred woodland character<input name="preferredWoodlandCharacter" defaultValue={order.preferredWoodlandCharacter || ""} /><small>This selects the woodland-character version; it does not change the production series from North Pole.</small></label><label>Tell us something wonderful…<textarea name="northPolePersonalization" defaultValue={order.northPolePersonalization || ""} /><small>Printer personalization for the North Pole letter—not a handwritten gift message.</small></label></fieldset>}
      <div data-import-preview role="status" style={{ whiteSpace: "pre-line" }} />
      <div className="profile-actions"><button type="submit" className="profile-button" disabled={order.existing}>Preview mailings</button><button type="button" className="btn secondary" onClick={async (event) => { if (!window.confirm(`Ignore Squarespace order #${order.orderNumber}?`)) return; const form = event.currentTarget.closest("form"); const error = form?.querySelector("[data-squarespace-import-error]"); try { await onIgnore(id); } catch (caught) { if (error) error.textContent = caught instanceof Error ? caught.message : "Could not ignore this order."; } }}>Ignore Order</button></div><small role="alert" data-squarespace-import-error />
    </form></details>})}</div>
  </section>;
}

function BatchPhotoReviews({ state, onConfirm, onDelete, today }: { state: BatchPhotoReviewState | null; onConfirm: NonNullable<ExceptionsProps["onConfirmPhotoReview"]>; onDelete: NonNullable<ExceptionsProps["onDeletePhotoReview"]>; today: string }) {
  if (state?.failed) return <p className="empty-state">Could not load batch-photo reviews.</p>;
  if (!state?.reviews.length) return null;
  return (
    <section className="photo-review-section" aria-label="Batch photos needing review">
      <div className="panel-head"><div><h3>Batch Photos</h3><p>Confirm any envelope names the app could not read safely.</p></div><span className="panel-count">{state.reviews.length} open</span></div>
      <div className="photo-review-grid">{state.reviews.map((review) => <PhotoReviewCard review={review} options={state.options.filter((option) => option.shipDate === review.batchDate)} onConfirm={onConfirm} onDelete={onDelete} isFuturePreparation={!!today && review.batchDate > today} key={review.id} />)}</div>
    </section>
  );
}

function PhotoReviewCard({ review, options, onConfirm, onDelete, isFuturePreparation }: { review: BatchPhotoReviewState["reviews"][number]; options: BatchPhotoReviewState["options"]; onConfirm: NonNullable<ExceptionsProps["onConfirmPhotoReview"]>; onDelete: NonNullable<ExceptionsProps["onDeletePhotoReview"]>; isFuturePreparation: boolean }) {
  const sortedOptions = [...options].sort((left, right) => left.recipientName.localeCompare(right.recipientName, undefined, { sensitivity: "base" }));
  return (
    <article className="photo-review-card">
      <img src={review.imageUrl} alt="Batch of envelopes needing name review" />
      <div><strong>{review.suggestedName ? `Possible match: ${review.suggestedName}` : review.extractedText === "Reading names…" ? "Reading names…" : "Name could not be read"}</strong><span>{formatDate(review.batchDate)}</span></div>
      <label><span>Attach this proof to</span><select defaultValue={review.suggestedMailingId ?? ""} data-photo-review-choice><option value="">Choose customer mailing…</option>{sortedOptions.map((option) => <option value={option.mailingId} key={option.mailingId}>{option.recipientName} · {option.character} · Letter {option.letterNumber}</option>)}</select></label>
      <button type="button" className="profile-button" onClick={async (event) => {
        const card = event.currentTarget.closest("article");
        const select = card?.querySelector("[data-photo-review-choice]") as HTMLSelectElement | null;
        const error = card?.querySelector("[data-photo-review-error]");
        if (!select?.value) { if (error) error.textContent = "Choose a customer mailing first."; return; }
        try { await onConfirm(review.id, select.value); }
        catch (caught) { if (error) error.textContent = caught instanceof Error ? caught.message : "Could not confirm this envelope."; }
      }}>{isFuturePreparation ? "Confirm & Attach Photo" : "Confirm & Mark Mailed"}</button>
      <button type="button" className="btn secondary" onClick={async (event) => {
        if (!window.confirm("Delete this uploaded batch photo and all of its review cards? This cannot be undone.")) return;
        const error = event.currentTarget.closest("article")?.querySelector("[data-photo-review-error]");
        try { await onDelete(review.id); }
        catch (caught) { if (error) error.textContent = caught instanceof Error ? caught.message : "Could not delete this photo."; }
      }}>Delete Photo</button>
      <small role="alert" data-photo-review-error />
    </article>
  );
}

function ExceptionRow({ item, onReview, onCustomerClick }: { item: DatasetException; onReview: (key: string) => void; onCustomerClick: (subscriberId: string) => void }) {
  const key = exceptionReviewKey(item);
  return (
    <article className={`exception-row ${item.severity === "High" ? "exception-row-critical" : ""}`}>
      <div className={`severity severity-${item.severity.toLowerCase()}`}>{item.severity}</div>
      <div>
        <h4><button type="button" className="link-button recipient-profile-link" onClick={() => onCustomerClick(item.subscriberId)}>{item.recipientName}</button></h4>
        <p>{item.reason}</p>
        {item.suggestedShipDate && (
          <div className="suggested-date">
            <span>Suggested ship date</span>
            <strong>{formatDate(item.suggestedShipDate)}</strong>
          </div>
        )}
        <div className="row-meta">
          <span>{formatDate(item.shipDate)}</span>
          <span>{item.status}</span>
          {item.sourceRow == null ? null : <span>Sheet row {item.sourceRow}</span>}
          <span className="mono">{item.mailingId}</span>
        </div>
      </div>
      <button type="button" className="icon-action" data-review={key} onClick={() => onReview(key)}>
        Reviewed
      </button>
    </article>
  );
}
