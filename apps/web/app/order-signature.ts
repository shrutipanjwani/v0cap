const signatureCountBytes = 1;
const ed25519SignatureBytes = 64;
const messageOffset = signatureCountBytes + ed25519SignatureBytes;

export async function verifyReviewedSignature(
  reviewed: Uint8Array,
  signedBytes: ArrayLike<number>,
  publicKey: ArrayLike<number>,
) {
  const signed = Uint8Array.from(signedBytes);
  if (reviewed[0] !== 1 || reviewed.length <= messageOffset) {
    throw new Error('The reviewed transaction is invalid. Reopen the order review.');
  }
  const message = Uint8Array.from(reviewed.subarray(messageOffset));
  if (signed[0] !== 1 || signed.length !== reviewed.length ||
      !message.every((byte, index) => byte === signed[messageOffset + index])) {
    throw new Error('The wallet changed the reviewed transaction. This approval was discarded.');
  }

  const key = await crypto.subtle.importKey('raw', Uint8Array.from(publicKey), 'Ed25519', false, ['verify']);
  if (!await crypto.subtle.verify('Ed25519', key, signed.slice(signatureCountBytes, messageOffset), message)) {
    throw new Error('The wallet signature could not be verified.');
  }
}
