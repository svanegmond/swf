import { registerPiEntryKinds } from "./pi-kinds.tsx";
import { registerSwfEntryKinds } from "./swf-kinds.tsx";

/** Single bootstrap seam for built-in transcript entry kinds. */
function registerBuiltinEntryKinds(): void {
  registerPiEntryKinds();
  registerSwfEntryKinds();
}

registerBuiltinEntryKinds();
