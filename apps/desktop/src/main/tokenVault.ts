import { app, safeStorage } from 'electron';

/**
 * Whether the operating system keeps a key for this app. Chromium's `basic_text` is a fixed
 * password that everybody knows, so it protects nothing. Tests must not ask for the keychain.
 */
async function hasKeyring(): Promise<boolean> {
  if (process.env['E2E_USER_DATA'] || process.env['E2E_VAULT_PATH']) return false;
  if (!app.isReady() || !(await safeStorage.isAsyncEncryptionAvailable())) return false;
  return process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text';
}

/** Encrypts the token with the keyring of the user, or returns null if there is none. */
export async function encryptToken(token: string): Promise<string | null> {
  try {
    if (!(await hasKeyring())) return null;
    return (await safeStorage.encryptStringAsync(token)).toString('base64');
  } catch (err) {
    console.error('[settings] the keyring cannot be used:', err);
    return null;
  }
}

/** Returns null if the keyring is locked or has another key by now. */
export async function decryptToken(encrypted: string): Promise<string | null> {
  try {
    return (await safeStorage.decryptStringAsync(Buffer.from(encrypted, 'base64'))).result;
  } catch (err) {
    console.error('[settings] the sync token cannot be decrypted:', err);
    return null;
  }
}
