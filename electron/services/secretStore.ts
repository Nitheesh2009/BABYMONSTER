import fs from 'node:fs';
import path from 'node:path';

export interface SafeStorageAdapter {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export type SecretSource =
  | 'safe_storage_dpapi'
  | 'environment_sealed_to_dpapi'
  | 'environment_only'
  | 'unconfigured';

export interface SecretBootstrapResult {
  configured: boolean;
  source: SecretSource;
  encryptedStorePath: string;
}

interface EncryptedSecretEnvelope {
  version: 1;
  encoding: 'base64';
  updatedAt: string;
  ciphertext: string;
}

const SECRET_FILE_NAME = 'secrets.enc.json';

function isValidApiKeyCandidate(value: string | undefined): value is string {
  if (!value) return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length < 12) return false;
  if (trimmed === 'MY_GEMINI_API_KEY' || trimmed === 'YOUR_GEMINI_API_KEY') return false;
  return true;
}

/**
 * Secure main-process API key manager backed by Electron safeStorage (Windows DPAPI).
 *
 * Security invariants:
 * - Never writes plaintext API keys to disk.
 * - Never logs the API key.
 * - Never returns or exposes the key to the renderer process.
 * - Persists across app restarts and updates in %APPDATA%\BABYMONSTER\secrets.enc.json.
 */
export function bootstrapEncryptedGeminiKey(options: {
  userDataDir: string;
  env: NodeJS.ProcessEnv;
  safeStorage: SafeStorageAdapter;
}): SecretBootstrapResult {
  fs.mkdirSync(options.userDataDir, { recursive: true });
  const storePath = path.join(options.userDataDir, SECRET_FILE_NAME);
  const envCandidate = options.env.GEMINI_API_KEY?.trim();
  const canEncrypt = Boolean(options.safeStorage.isEncryptionAvailable());

  // 1. If a fresh valid key is supplied in environment (e.g., first-time setup or key rotation),
  // seal it immediately into OS-encrypted storage (Windows DPAPI) so future launches work without .env.
  if (isValidApiKeyCandidate(envCandidate)) {
    options.env.GEMINI_API_KEY = envCandidate;
    if (canEncrypt) {
      try {
        const encrypted = options.safeStorage.encryptString(envCandidate);
        const envelope: EncryptedSecretEnvelope = {
          version: 1,
          encoding: 'base64',
          updatedAt: new Date().toISOString(),
          ciphertext: encrypted.toString('base64'),
        };
        fs.writeFileSync(storePath, JSON.stringify(envelope, null, 2), {
          encoding: 'utf8',
          mode: 0o600,
        });
        return {
          configured: true,
          source: 'environment_sealed_to_dpapi',
          encryptedStorePath: storePath,
        };
      } catch {
        return {
          configured: true,
          source: 'environment_only',
          encryptedStorePath: storePath,
        };
      }
    }
    return {
      configured: true,
      source: 'environment_only',
      encryptedStorePath: storePath,
    };
  }

  // 2. Otherwise hydrate process.env.GEMINI_API_KEY from DPAPI-encrypted store on disk.
  if (canEncrypt && fs.existsSync(storePath)) {
    try {
      const raw = fs.readFileSync(storePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<EncryptedSecretEnvelope>;
      if (parsed.version === 1 && typeof parsed.ciphertext === 'string' && parsed.ciphertext.length > 0) {
        const decrypted = options.safeStorage.decryptString(Buffer.from(parsed.ciphertext, 'base64'));
        if (isValidApiKeyCandidate(decrypted)) {
          options.env.GEMINI_API_KEY = decrypted.trim();
          return {
            configured: true,
            source: 'safe_storage_dpapi',
            encryptedStorePath: storePath,
          };
        }
      }
    } catch {
      // Corrupt or different-user DPAPI blob — fail closed without crashing app startup.
    }
  }

  return {
    configured: false,
    source: 'unconfigured',
    encryptedStorePath: storePath,
  };
}
