// Paystack Inline checkout — the browser half of the ₦8,000 verification fee.
//
// The server initializes the transaction and returns its reference plus the
// public key; this module only opens the popup. Confirmation always happens
// server-side (/api/payments/verify), so a closed or tampered popup cannot
// unlock a verification on its own.
//
// Docs: https://paystack.com/docs/payments/accept-payments/#popup

const INLINE_SRC = "https://js.paystack.co/v1/inline.js";

let loader = null;

function loadInline() {
  if (typeof window !== "undefined" && window.PaystackPop) {
    return Promise.resolve(window.PaystackPop);
  }
  if (!loader) {
    loader = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = INLINE_SRC;
      script.async = true;
      script.onload = () => {
        if (window.PaystackPop) resolve(window.PaystackPop);
        else reject(new Error("The payment window did not load. Check your connection and try again."));
      };
      script.onerror = () => {
        reject(new Error("Could not reach Paystack. Check your connection and try again."));
      };
      document.head.appendChild(script);
    }).catch((error) => {
      loader = null; // let the next attempt retry the download
      throw error;
    });
  }
  return loader;
}

// Resolves with Paystack's response on success, or null when the officer
// closes the popup without paying.
export async function payWithPaystack({ publicKey, email, amountKobo, reference, metadata }) {
  if (!publicKey) throw new Error("Card payments are not configured on this server yet.");
  const PaystackPop = await loadInline();

  return new Promise((resolve, reject) => {
    try {
      const handler = PaystackPop.setup({
        key: publicKey,
        email,
        amount: amountKobo,
        ref: reference,
        currency: "NGN",
        metadata: metadata || {},
        callback: (response) => resolve(response || { reference }),
        onClose: () => resolve(null),
      });
      handler.openIframe();
    } catch (e) {
      reject(new Error(e?.message || "Could not open the payment window."));
    }
  });
}
