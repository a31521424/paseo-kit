// The only module that touches browser globals. Every export checks Platform.OS and does nothing
// elsewhere; the desktop app is a browser too and loads the same routes under paseo://app.
import { Platform } from "react-native";

interface DomElement {
  style: Record<string, string>;
  setAttribute(name: string, value: string): void;
  appendChild(child: DomElement): void;
  remove(): void;
  click(): void;
}

interface KeyEvent {
  key?: string;
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  repeat: boolean;
  defaultPrevented: boolean;
  preventDefault(): void;
}

declare const document: { createElement(tag: string): DomElement; body: DomElement };
declare const window: {
  addEventListener(type: "keydown", listener: (event: KeyEvent) => void): void;
  removeEventListener(type: "keydown", listener: (event: KeyEvent) => void): void;
};
declare const location: { pathname: string };
declare const navigator: { platform?: string; userAgent?: string; userAgentData?: { platform?: string } } | undefined;

// React Native types Blob with string parts only; browsers also take binary ones.
const WebBlob = Blob as unknown as new (parts: readonly Uint8Array[], options: { type: string }) => Blob;

export const isWeb = Platform.OS === "web";

const isMac =
  isWeb && /mac/i.test(navigator?.userAgentData?.platform ?? navigator?.platform ?? navigator?.userAgent ?? "");

/** The save shortcut as this platform writes it. */
export const SAVE_SHORTCUT = isMac ? "⌘S" : "Ctrl+S";

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Hands the bytes to the browser's download flow under the given file name. */
export function saveFile(parts: readonly Uint8Array[], name: string): void {
  if (!isWeb) return;
  const url = URL.createObjectURL(new WebBlob(parts, { type: "application/octet-stream" }));
  const link = document.createElement("a");
  link.setAttribute("href", url);
  link.setAttribute("download", name);
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
  // The download has its own reference by now; give slow browsers a moment anyway.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * Calls `onSave` for Cmd+S on macOS and Ctrl+S elsewhere. A key press something else already
 * handled, such as the file editor saving its changes, is left alone.
 */
export function listenForSaveShortcut(onSave: (event: KeyEvent) => void): () => void {
  if (!isWeb) return () => {};
  const listener = (event: KeyEvent) => {
    if (event.defaultPrevented || event.repeat || event.shiftKey || event.altKey) return;
    // The physical S key, so the shortcut also works on layouts where it types another letter.
    // Autofill dispatches keydown events without a key, hence the fallbacks.
    if (event.code !== "KeyS" && (event.key ?? "").toLowerCase() !== "s") return;
    if (isMac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey) return;
    onSave(event);
  };
  window.addEventListener("keydown", listener);
  return () => window.removeEventListener("keydown", listener);
}

/** The key listener runs outside Command Center and needs the workspace on screen. */
export function currentWorkspace(): { serverId: string; workspaceId: string } | null {
  if (!isWeb) return null;
  try {
    const route = /^\/h\/([^/]+)\/workspace\/([^/?#]+)\/?$/.exec(location.pathname);
    if (!route) return null;
    // Paseo encodes IDs containing non-URL-safe characters as unpadded base64url.
    let workspaceId = decodeURIComponent(route[2]);
    if (workspaceId.startsWith("b64_")) {
      const encoded = workspaceId.slice(4).replace(/-/g, "+").replace(/_/g, "/");
      workspaceId = new TextDecoder("utf-8", { fatal: true }).decode(base64ToBytes(encoded));
    }
    return workspaceId ? { serverId: decodeURIComponent(route[1]), workspaceId } : null;
  } catch {
    return null;
  }
}
