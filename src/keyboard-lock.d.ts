// Keyboard Lock, which Chrome has but TypeScript's DOM types leave out, as it
// is not a web standard yet. Chrome holds a lock only in full screen.

interface Keyboard {
  lock(keyCodes?: string[]): Promise<void>;
  unlock(): void;
}

interface Navigator {
  readonly keyboard?: Keyboard;
}
