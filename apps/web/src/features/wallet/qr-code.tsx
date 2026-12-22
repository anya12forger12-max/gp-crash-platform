import { useEffect, useState } from "react";
import QRCode from "qrcode";

/**
 * Renders the server-provided deposit URI as a real QR code.
 *
 * `qrData` is an opaque string from the payment service (e.g.
 * `USDT:TRC20:<address>`). Rendering it as an image — rather than printing the
 * raw string — is what makes the deposit screen usable from a phone camera.
 */
export function DepositQr({ value, label }: { value: string; label: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let stop = false;
    setSrc(null);
    setFailed(false);
    void QRCode.toDataURL(value, {
      errorCorrectionLevel: "M",
      margin: 1,
      width: 220,
      color: { dark: "#0b0e14", light: "#ffffff" },
    })
      .then((url) => {
        if (!stop) setSrc(url);
      })
      .catch(() => {
        if (!stop) setFailed(true);
      });
    return () => {
      stop = true;
    };
  }, [value]);

  if (failed) return null;

  return (
    <div className="flex flex-col items-center gap-2">
      <div className="rounded-[var(--radius-lg)] bg-white p-3 shadow-md ring-1 ring-[var(--hairline)]">
        {src ? (
          <img src={src} alt={label} className="h-[180px] w-[180px]" />
        ) : (
          <div className="skeleton-shimmer h-[180px] w-[180px] rounded-md" />
        )}
      </div>
      <p className="text-[var(--text-xs)] text-[var(--text-muted)]">Scan to copy the deposit address</p>
    </div>
  );
}
