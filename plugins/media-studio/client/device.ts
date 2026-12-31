import { Platform } from "react-native";
import { SaveCanceledError, type SaveSink } from "./web";

// Saving files on iOS and Android. The plugin API has no call for it, so this uses the two Expo
// modules the app saves its own downloads with. Expo keeps the native modules of an app on
// `globalThis.expo.modules` (its `requireNativeModule` reads them there). This is the only file
// that touches them, and `canSaveToDevice` is false where one is missing.

interface NativeFile {
  readonly uri: string;
  readonly exists: boolean;
  create(options: { intermediates: boolean; overwrite: boolean }): void;
  write(content: string | Uint8Array, options?: { append: boolean }): void;
  textSync(): string;
  delete(): void;
}

interface NativeDirectory {
  readonly uri: string;
  readonly exists: boolean;
  createFile(name: string, mimeType: string): { readonly uri: string };
  delete(): void;
}

interface NativeModules {
  FileSystem?: {
    cacheDirectory: string;
    documentDirectory: string;
    FileSystemFile: new (uri: string) => NativeFile;
    FileSystemDirectory: new (uri: string) => NativeDirectory;
    /** Android's folder picker. The app keeps its access to the folder across restarts. */
    pickDirectoryAsync(initialUri?: string): Promise<{ readonly uri: string }>;
  };
  ExpoSharing?: { shareAsync(uri: string, options: { dialogTitle?: string }): Promise<void> };
}

function nativeModules(): NativeModules {
  if (Platform.OS === "web") return {};
  return (globalThis as { expo?: { modules?: NativeModules } }).expo?.modules ?? {};
}

export function canSaveToDevice(): boolean {
  const { FileSystem, ExpoSharing } = nativeModules();
  return !!FileSystem?.FileSystemFile && (Platform.OS === "android" ? !!FileSystem.pickDirectoryAsync : !!ExpoSharing);
}

/** Where Android's folder picker opens; the gallery shows what is saved there. */
const MOVIES = "content://com.android.externalstorage.documents/document/primary%3AMovies";

function folderNote(): NativeFile {
  const { FileSystem } = nativeModules();
  return new FileSystem!.FileSystemFile(`${FileSystem!.documentDirectory}paseo-media-studio-folder.txt`);
}

/** The Android folder downloads go to, once the user picked one. */
export function saveFolder(): string | null {
  if (Platform.OS !== "android" || !canSaveToDevice()) return null;
  try {
    const note = folderNote();
    return note.exists ? note.textSync() || null : null;
  } catch {
    return null;
  }
}

/** Asks for the Android folder to save to. Throws SaveCanceledError when the user picks none. */
export async function pickSaveFolder(): Promise<string> {
  let uri: string;
  try {
    uri = (await nativeModules().FileSystem!.pickDirectoryAsync(MOVIES)).uri;
  } catch {
    throw new SaveCanceledError();
  }
  folderNote().write(uri);
  return uri;
}

/** "Movies/Renders" for `content://…/tree/primary%3AMovies%2FRenders`. */
export function folderLabel(uri: string): string {
  const tree = decodeURIComponent(/\/tree\/([^/]+)/.exec(uri)?.[1] ?? uri);
  return tree.slice(tree.indexOf(":") + 1) || tree;
}

/** A new, empty file in the save folder; asks for a folder when there is none or it is gone. */
async function createInFolder(name: string): Promise<{ file: NativeFile; folder: string }> {
  const { FileSystem } = nativeModules();
  const create = (folder: string) => {
    // With this type Android keeps the name as it is and tells the format from its extension.
    const { uri } = new FileSystem!.FileSystemDirectory(folder).createFile(name, "application/octet-stream");
    return { file: new FileSystem!.FileSystemFile(uri), folder };
  };
  const remembered = saveFolder();
  if (remembered) {
    try {
      return create(remembered);
    } catch {
      // Deleted, or its permission was revoked: ask again.
    }
  }
  return create(await pickSaveFolder());
}

let sharedBefore = false;

/** A file in the app's cache, for the share sheet. Those of earlier runs of the app are removed. */
function createForSharing(name: string): NativeFile {
  const { FileSystem } = nativeModules();
  const folder = `${FileSystem!.cacheDirectory}paseo-media-studio/`;
  const earlier = new FileSystem!.FileSystemDirectory(folder);
  if (!sharedBefore && earlier.exists) earlier.delete();
  sharedBefore = true;
  const file = new FileSystem!.FileSystemFile(`${folder}${Date.now()}/${encodeURIComponent(name)}`);
  file.create({ intermediates: true, overwrite: true });
  return file;
}

/** Android: a file in the folder the user picked. iOS: the share sheet, with Save Video and Save to Files. */
export async function openDeviceSink(name: string): Promise<SaveSink> {
  const android = Platform.OS === "android";
  const { file, folder } = android ? await createInFolder(name) : { file: createForSharing(name), folder: null };
  return {
    savedTo: folder ? folderLabel(folder) : undefined,
    async write(bytes) {
      // Not through `file.open()`: on Android its handle for a picked folder's file soon goes bad.
      file.write(bytes, { append: true });
    },
    async close() {
      // Not awaited: the sheet stays up as long as the user likes, and the file is already here.
      if (!android) void nativeModules().ExpoSharing!.shareAsync(file.uri, { dialogTitle: name }).catch(() => undefined);
    },
    async abort() {
      file.delete();
    },
  };
}
