import { useEffect, useState } from "react";
import { useOutletContext } from "react-router-dom";
import { api } from "../api.js";
import { payWithPaystack } from "../lib/paystack.js";
import IntakeForm from "../components/intake/IntakeForm.jsx";
import ComparisonResults from "../components/intake/ComparisonResults.jsx";
import GuidanceCards from "../components/intake/GuidanceCards.jsx";

const EMPTY_FORM = {
  examType: "waec",
  examNumber: "",
  examYear: "",
  examSubType: "SSCEINT",
  nin: "",
  serialNumber: "",
  pinCode: "",
};

const BOARD_LABEL = { waec: "WAEC WASSCE", neco: "NECO SSCE", nabteb: "NABTEB" };

const VERDICT_TOAST = {
  match: "Comparison complete — both sources agree. Review before saving.",
  mismatch: "Comparison found discrepancies — review the differences below.",
  incomplete: "Comparison finished, but some fields need manual confirmation.",
  unavailable: "The official source is unavailable — only the photo was captured.",
};

// Dynamic validation: only fields the officer has touched (or that blocked
// a submit) show errors; every error clears as soon as the field changes.
function validate(form, image) {
  const errors = {};
  const number = form.examNumber.trim();
  if (!number) errors.examNumber = "Enter the student's exam number.";
  else if (number.length < 4) errors.examNumber = "Exam numbers have at least 4 characters.";
  if (!/^\d{4}$/.test(form.examYear.trim())) {
    errors.examYear = "Enter the four-digit examination year, e.g. 2024.";
  }
  if (!image) errors.image = "Upload a photo of the physical result.";
  return errors;
}

const mimeOf = (dataUrl) => {
  const m = /^data:([^;,]+)/.exec(dataUrl || "");
  return m ? m[1] : "image/jpeg";
};

export default function NewVerification() {
  const { onToast, onRecordCreated, onNavigate } = useOutletContext();
  const [form, setForm] = useState(EMPTY_FORM);
  const [fileName, setFileName] = useState("");
  const [image, setImage] = useState(null);
  const [result, setResult] = useState(null);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  // A paid-but-unspent Paystack reference. Kept here so a server-side failure
  // (where the fee is released) does not make the officer pay twice.
  const [paidReference, setPaidReference] = useState("");
  const [testMode, setTestMode] = useState(false);
  // false only once the server has told us it has neither Paystack keys nor
  // test mode. Unknown (before the fetch) stays true so the button works.
  const [paymentsReady, setPaymentsReady] = useState(true);

  // Test mode is a server setting; the UI only reflects it so the officer is
  // never misled into thinking a simulated run was a real check.
  useEffect(() => {
    let alive = true;
    api
      .paymentConfig()
      .then((cfg) => {
        if (!alive) return;
        setTestMode(Boolean(cfg.testMode));
        setPaymentsReady(Boolean(cfg.testMode || cfg.configured));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const setField = (key) => (e) => {
    const value = e.target.value;
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((errs) => (errs[key] ? { ...errs, [key]: undefined } : errs));
  };

  const clearForm = () => {
    setForm(EMPTY_FORM);
    setFileName("");
    setImage(null);
    setResult(null);
    setErrors({});
    setPaidReference("");
  };

  const handleImage = (dataUrl) => {
    setImage(dataUrl);
    setFileName((name) => name || "result-photo.jpg");
    setErrors((errs) => (errs.image ? { ...errs, image: undefined } : errs));
  };

  // Opens Paystack for the ₦8,000 fee and confirms it server-side. Returns the
  // confirmed reference; throws when the officer cancels or the charge fails.
  const payForVerify = async () => {
    const init = await api.initializePayment({
      examType: form.examType,
      examNumber: form.examNumber.trim(),
      examYear: form.examYear.trim(),
    });

    // Test mode: the server already created a simulated paid reference.
    if (init.testMode) {
      setPaidReference(init.reference);
      return init.reference;
    }

    const response = await payWithPaystack({
      publicKey: init.publicKey,
      email: init.email,
      amountKobo: init.amountKobo,
      reference: init.reference,
      metadata: {
        purpose: "Verify AI result verification",
        examType: form.examType,
        examNumber: form.examNumber.trim(),
        examYear: form.examYear.trim(),
      },
    });
    if (!response) {
      const cancelled = new Error("Payment cancelled — the official result was not fetched.");
      cancelled.cancelled = true;
      throw cancelled;
    }

    const confirmed = await api.verifyPayment({ reference: response.reference || init.reference });
    setPaidReference(confirmed.reference);
    return confirmed.reference;
  };

  const runVerify = async () => {
    const found = validate(form, image);
    setErrors(found);
    if (Object.values(found).some(Boolean)) {
      onToast("Fix the highlighted fields, then try again.");
      return;
    }
    if (!paymentsReady) {
      onToast("Card payments are not configured on this server yet.");
      return;
    }

    setBusy(true);
    let reference = paidReference;
    try {
      // The official fetch only runs after Paystack confirms the fee.
      if (!reference) reference = await payForVerify();

      const data = await api.verify({
        examType: form.examType,
        examNumber: form.examNumber.trim(),
        examYear: form.examYear.trim(),
        examSubType: form.examType === "nabteb" && form.examSubType === "SSCEINT" ? "MJ" : form.examSubType,
        nin: form.nin.trim(),
        serialNumber: form.serialNumber.trim(),
        pinCode: form.pinCode.trim(),
        image,
        mimeType: mimeOf(image),
        paymentReference: reference,
      });
      // That reference is now spent on this successful run.
      setResult(data);
      if (data.paymentReleased) {
        // The provider failed before doing any official check, so the server
        // released the fee. Keep the reference for the retry.
        setPaidReference(reference);
        onToast("Official source unavailable — your ₦8,000 payment was not used. Retry once the provider is back.");
      } else {
        setPaidReference("");
        onToast(VERDICT_TOAST[data.comparison.verdict] || VERDICT_TOAST.incomplete);
      }
    } catch (e) {
      // A rejected reference (used/invalid) must not be retried for free.
      if (e.status === 402) setPaidReference("");
      onToast(e.message || "Verification is unavailable right now. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!result) return;
    const { official, extracted, comparison, summary, status } = result;
    const examNumber = form.examNumber.trim();

    const yearSuffix = form.examYear.trim() ? ` · ${form.examYear.trim()}` : "";
    const subtypeSuffix = form.examType === "neco" ? ` (${form.examSubType === "SSCEEXT" ? "External" : "Internal"})` : "";
    const examLabel = `${BOARD_LABEL[form.examType]}${subtypeSuffix}${yearSuffix}`;

    // The record is filed from the uploaded document — the photo the officer
    // submitted — not from the exam board's portal. The portal copy is still
    // stored alongside it (official) so the side-by-side comparison, and the
    // differences printed on the PDF, travel with the record.
    const fromPhoto = extracted?.ok ? String(extracted.candidateName || "").trim() : "";
    const fromPortal = official?.ok ? String(official.candidateName || "").trim() : "";
    const candidateName = fromPhoto || fromPortal;

    setBusy(true);
    try {
      await api.createRecord({
        candidateId: examNumber,
        candidateName,
        exam: examLabel,
        result: summary,
        findings: comparison.findings,
        sourceText: "",
        status,
        examType: form.examType,
        examNumber,
        examYear: form.examYear.trim(),
        examSubType: form.examSubType,
        official,
        extracted,
        comparison,
        verdict: comparison.verdict,
        image,
      });
      onToast(
        status === "Escalated"
          ? "Record saved and escalated for further attention."
          : "Record submitted for authorised human review."
      );
      clearForm();
      onRecordCreated();
      onNavigate("/archive");
    } catch (e) {
      onToast(e.message || "Could not save this record. Check the service connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">WORKSPACE / INTAKE</div>
          <h1>New results verification</h1>
          <p className="lede">Enter the student's exam number and upload their physical result for comparison.</p>
        </div>
        <div className="step-pill">
          <span>01</span> Capture details
        </div>
      </div>

      {testMode && (
        <div className="test-mode-banner" role="status">
          <strong>Test mode</strong>
          <span>
            Payments are simulated and official records come from the demo fixture. No card is
            charged and no provider wallet is used.
          </span>
        </div>
      )}

      <IntakeForm
        form={form}
        setField={setField}
        errors={errors}
        fileName={fileName}
        onFileName={setFileName}
        onImage={handleImage}
        onToast={onToast}
        onClear={clearForm}
        onRun={runVerify}
        busy={busy}
        testMode={testMode}
        paymentsReady={paymentsReady}
      />

      {result && <ComparisonResults result={result} busy={busy} onSave={save} />}

      <GuidanceCards analysisDone={!!result} />
    </>
  );
}
