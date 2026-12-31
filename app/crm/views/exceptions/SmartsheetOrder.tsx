import { useState, type FormEvent } from "react";

type Preview = {
  rows: { letter: number; character: string; shipDate: string }[];
  existing: number;
  missing: number;
  confirmation: string;
};

export default function SmartsheetOrder() {
  const [orderNumber, setOrderNumber] = useState("");
  const [firstDate, setFirstDate] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const action = preview ? "sync" : "preview";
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

  return <details className="photo-review-section">
    <summary>Sync one saved order to Smartsheet</summary>
    <form onSubmit={submit}>
      <fieldset disabled={busy}>
        <label>Order number <input required inputMode="numeric" pattern="[0-9]{1,12}" value={orderNumber}
          onChange={(event) => { setOrderNumber(event.target.value); setPreview(undefined); }} /></label>
        <label>Approved first mailing date <input required type="date" value={firstDate}
          onChange={(event) => { setFirstDate(event.target.value); setPreview(undefined); }} /></label>
        {preview && <>
          <p>{preview.existing} already in Smartsheet · {preview.missing} to add</p>
          <ul>{preview.rows.map((row) => <li key={row.letter}>{row.character} letter {row.letter} · {row.shipDate}</li>)}</ul>
        </>}
        <button className="profile-button" type="submit">{preview ? "Confirm Smartsheet sync" : "Preview Smartsheet rows"}</button>
      </fieldset>
      <p role="status">{busy ? "Checking Smartsheet…" : message}</p>
    </form>
  </details>;
}
