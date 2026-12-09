import crypto from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;

export function encryptSecret(plainText: string, hexKey?: string): { value: string; encrypted: boolean } {
  if (!hexKey) {
    return { value: plainText, encrypted: false };
  }

  const key = Buffer.from(hexKey, 'hex');
  if (key.length !== 32) {
    throw new Error('TOKEN_ENCRYPTION_KEY inválida: precisa ter 32 bytes (64 chars hex).');
  }

  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    value: `${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`,
    encrypted: true,
  };
}

export function decryptSecret(storedValue: string, encrypted: boolean, hexKey?: string): string {
  if (!encrypted) {
    return storedValue;
  }

  if (!hexKey) {
    throw new Error(
      'Os tokens Google no Supabase estão criptografados, mas TOKEN_ENCRYPTION_KEY não está definida no .env.'
    );
  }

  const key = Buffer.from(hexKey, 'hex');
  const parts = storedValue.split(':');
  if (parts.length !== 3) {
    throw new Error('Formato de token criptografado inválido.');
  }

  const [ivB64, authTagB64, cipherB64] = parts as [string, string, string];
  const iv = Buffer.from(ivB64, 'base64');
  const authTag = Buffer.from(authTagB64, 'base64');
  const ciphertext = Buffer.from(cipherB64, 'base64');

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}
