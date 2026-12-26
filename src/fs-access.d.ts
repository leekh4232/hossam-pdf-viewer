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

type FilePickerTypes = { description?: string; accept: Record<string, string[]> }[];

interface Window {
  showOpenFilePicker(options?: { types?: FilePickerTypes; startIn?: 'desktop' | 'documents' | 'downloads' }): Promise<FileSystemFileHandle[]>;
  showSaveFilePicker(options?: { suggestedName?: string; types?: FilePickerTypes; startIn?: 'desktop' | 'documents' | 'downloads' }): Promise<FileSystemFileHandle>;
}
