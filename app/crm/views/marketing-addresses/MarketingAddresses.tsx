import type { MarketingAddressState } from "@/lib/client/marketing-addresses";
import { includesText } from "@/lib/client/selectors";
import { formatDate } from "@/lib/domain/format";

export default function MarketingAddresses({ state, query, onCustomerClick }: { state: MarketingAddressState | null; query: string; onCustomerClick: (subscriberId: string) => void }) {
  if (!state || state.loading) return <section className="data-panel"><p className="empty-state">Loading marketing addresses…</p></section>;
  if (state.failed) return <section className="data-panel"><p className="empty-state">Could not load marketing addresses.</p></section>;
  const rows = state.rows.filter((row) => includesText([row.buyerName, row.email, row.billingAddress, row.recipientName, row.mailingAddress, row.character, row.plan, row.endDate, row.orderNumber], query));
  return <section className="data-panel" aria-label="Marketing addresses">
    <div className="panel-head"><div><h3>Marketing Addresses</h3><p>Purchaser and recipient addresses for thank-you notes and gift campaigns.</p></div><span className="panel-count">{rows.length} orders</span></div>
    {rows.length ? <div className="marketing-address-list">{rows.map((row) => <article className="marketing-address-card" key={row.orderId}>
      <div className="marketing-address-buyer">
        <span className="section-label">Purchaser · Billing address</span>
        <button type="button" className="link-button recipient-profile-link" onClick={() => onCustomerClick(row.subscriberId)}>{row.buyerName || "Purchaser name unavailable"}</button>
        <span>{row.billingAddress || "Billing address unavailable"}</span>
        {row.email && <small>{row.email}</small>}
        <small>Order #{row.orderNumber}</small>
      </div>
      <div>
        <span className="section-label">Recipient · Mailing address</span>
        <strong>{row.recipientName}</strong>
        <span>{row.mailingAddress || "Mailing address unavailable"}</span>
        <small>{row.character} · {row.plan}</small>
        {row.endDate && <span className={row.endingSoon ? "marketing-ending-soon" : ""}>{row.endingSoon ? "Ending soon · " : "Ends "}{formatDate(row.endDate)}</span>}
      </div>
    </article>)}</div> : <p className="empty-state">No orders match this search.</p>}
  </section>;
}
