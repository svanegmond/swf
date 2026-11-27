import { useEffect, useState } from "react";

function base64ToBytes(data: string): Uint8Array | undefined {
  try {
    const binary = atob(data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return undefined;
  }
}

/** Thumbnail from a stored user-message image part (the same bytes the model saw). */
export function VisionThumb({ mimeType, data }: { mimeType: string; data: string }) {
  const [src, setSrc] = useState<string | undefined>();

  useEffect(() => {
    const bytes = base64ToBytes(data);
    if (!bytes) {
      setSrc(undefined);
      return;
    }
    const blob = new Blob([bytes.slice()], { type: mimeType });
    const url = URL.createObjectURL(blob);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [data, mimeType]);

  if (!src) {
    return <div className="attach-thumb attach-thumb-missing" data-attach-vision="missing" aria-hidden />;
  }
  return <img className="attach-thumb" src={src} alt="" data-attach-vision="true" />;
}
