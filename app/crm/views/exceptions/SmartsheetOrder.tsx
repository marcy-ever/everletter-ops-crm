import { useState, type FormEvent } from "react";

type Preview = {
  rows: { letter: number; character: string; shipDate: string }[];
  existing: number;
  missing: number;
  confirmation: string;
};

type HistoryPreview = {
  edition: string;
  correctedAddress?: string;
  confirmation: string;
  requiresFrozenPacketVerification: boolean;
  historicalGaps: { letter: number; date: string; status: string }[];
  proposed: { letter: number; date: string }[];
};

export default function SmartsheetOrder() {
  const [orderNumber, setOrderNumber] = useState("");
  const [firstDate, setFirstDate] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const [history, setHistory] = useState<HistoryPreview>();
  const [correction, setCorrection] = useState({ street: "", city: "", state: "", zip: "", customerConfirmed: false });
  const [packetVerified, setPacketVerified] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const action = preview ? "sync" : "preview";
    setHistory(undefined);
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/smartsheet-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderNumber, firstDate, action, confirmation: preview?.confirmation }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      if (action === "preview") setPreview(result);
      else {
        setPreview(undefined);
        setMessage(`Verified ${result.existing + result.missing} mailings in Smartsheet. Added ${result.missing}.`);
      }
    } catch (error) {
      setPreview(undefined);
      setMessage(error instanceof Error ? error.message : "Could not verify the order.");
    } finally {
      setBusy(false);
    }
  }

  async function checkHistory(apply: boolean) {
    if (busy) return;
    setBusy(true);
    setPreview(undefined);
    setHistory(undefined);
    setMessage("");
    try {
      const response = await fetch("/api/smartsheet-order/history-preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderNumber, firstDate, confirmation: apply ? history?.confirmation : undefined, frozenPacketVerified: packetVerified,
          addressCorrection: correction.customerConfirmed ? correction : undefined }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setPacketVerified(false);
      setHistory(apply ? undefined : result);
      if (apply) setMessage("Renewal saved in the CRM. Preview its two new rows before syncing to Smartsheet.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not verify the order.");
    } finally {
      setBusy(false);
    }
  }

  return <details className="photo-review-section">
    <summary>Sync one saved order to Smartsheet</summary>
    <form onSubmit={submit}>
      <fieldset disabled={busy}>
        <label>Order number <input required inputMode="numeric" pattern="[0-9]{1,12}" value={orderNumber}
          onChange={(event) => { setOrderNumber(event.target.value); setPreview(undefined); setHistory(undefined); setPacketVerified(false); }} /></label>
        <label>Approved first mailing date <input required type="date" value={firstDate}
          onChange={(event) => { setFirstDate(event.target.value); setPreview(undefined); setHistory(undefined); setPacketVerified(false); }} /></label>
        {preview && <>
          <p>{preview.existing} already in Smartsheet · {preview.missing} to add</p>
          <ul>{preview.rows.map((row) => <li key={row.letter}>{row.character} letter {row.letter} · {row.shipDate}</li>)}</ul>
        </>}
        <details>
          <summary>Customer-confirmed New Oliver address correction</summary>
          {(["street", "city", "state", "zip"] as const).map((field) => <label key={field}>
            {field} <input value={correction[field]} onChange={(event) => {
              setCorrection({ ...correction, [field]: event.target.value, customerConfirmed: false });
              setHistory(undefined);
              setPacketVerified(false);
            }} />
          </label>)}
          <label><input type="checkbox" checked={correction.customerConfirmed} onChange={(event) => {
            setCorrection({ ...correction, customerConfirmed: event.target.checked });
            setHistory(undefined);
            setPacketVerified(false);
          }} /> I verified this new mailing address with the customer.</label>
        </details>
        {history && <>
          <p>{history.edition} · Review recovered history and the two new mailings.</p>
          {history.correctedAddress && <p>New letters will ship to {history.correctedAddress}.</p>}
          <ul>
            {history.historicalGaps.map((row) => <li key={row.letter}>Missing CRM letter {row.letter} · {row.date} · {row.status}</li>)}
            {history.proposed.map((row) => <li key={row.letter}>Proposed letter {row.letter} · {row.date}</li>)}
          </ul>
          {history.requiresFrozenPacketVerification && <label>
            <input type="checkbox" checked={packetVerified} onChange={(event) => setPacketVerified(event.target.checked)} />
            I verified the exact January 1 letter is already in the frozen printer packet.
          </label>}
          <button type="button" className="profile-button"
            disabled={history.requiresFrozenPacketVerification && !packetVerified}
            onClick={() => checkHistory(true)}>Recover history and apply renewal</button>
        </>}
        {!preview && <button type="button" className="profile-button" disabled={!/^\d{1,12}$/.test(orderNumber) || !firstDate}
          onClick={() => checkHistory(false)}>Check legacy renewal history</button>}
        <button className="profile-button" type="submit">{preview ? "Confirm Smartsheet sync" : "Preview Smartsheet rows"}</button>
      </fieldset>
      <p role="status">{busy ? "Checking Smartsheet…" : message}</p>
    </form>
  </details>;
}
