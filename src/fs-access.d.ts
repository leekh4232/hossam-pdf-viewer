// Parts of the File System Access API that Chrome has but TypeScript's DOM
// types leave out, as they are not a web standard yet.

type FilePermissionMode = { mode?: 'read' | 'readwrite' };

interface FileSystemHandle {
  queryPermission(descriptor?: FilePermissionMode): Promise<PermissionState>;
  requestPermission(descriptor?: FilePermissionMode): Promise<PermissionState>;
}

interface DataTransferItem {
  getAsFileSystemHandle(): Promise<FileSystemHandle | null>;
}

interface Window {
  showOpenFilePicker(options?: { types?: { description?: string; accept: Record<string, string[]> }[] }): Promise<FileSystemFileHandle[]>;
}
