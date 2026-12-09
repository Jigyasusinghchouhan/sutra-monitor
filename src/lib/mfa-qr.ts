import QRCode from "qrcode";

/**
 * Render an otpauth:// URI as a self-contained SVG string, entirely locally (no network, no third-party
 * service). Deterministic for a given input. Error correction M, 4-module quiet zone, black on white
 * for maximum scanner contrast. Throws on failure (no silent fallback).
 */
export async function otpauthQrSvg(uri: string): Promise<string> {
  if (!uri.startsWith("otpauth://")) throw new Error("not an otpauth URI");
  return QRCode.toString(uri, {
    type: "svg",
    errorCorrectionLevel: "M",
    margin: 4,
    width: 240,
    color: { dark: "#000000", light: "#ffffff" },
  });
}
