// Verifiable public-key encryption to the regulator's key.
//
// Same construction as o1js Encryption.encryptV2 (Poseidon-sponge keystream
// over an ephemeral Diffie-Hellman secret on the Pallas curve), except that
// the ephemeral scalar r is passed in explicitly. The prover chooses r off-chain,
// computes the ciphertext it will upload, and then re-computes the very same
// ciphertext inside the circuit from the committed record fields. The circuit
// therefore proves that the uploaded ciphertext encrypts exactly the committed
// values; the regulator decrypts with o1js Encryption.decryptV2.

import { Field, Group, Poseidon } from 'o1js';

export function encryptWithRandomness(message, regulatorPublicKey, r) {
  const ephemeralPublicKey = Group.generator.scale(r);
  const sharedSecret = regulatorPublicKey.toGroup().scale(r);
  const sponge = new Poseidon.Sponge();
  sponge.absorb(sharedSecret.x);
  const cipherText = [];
  for (let n = 0; n < message.length; n++) {
    sponge.absorb(n === message.length - 1 ? Field(1) : Field(0));
    const encryptedChunk = message[n].add(sponge.squeeze());
    cipherText.push(encryptedChunk);
    sponge.absorb(encryptedChunk);
  }
  cipherText.push(sponge.squeeze()); // authentication tag
  return { publicKey: ephemeralPublicKey, cipherText };
}

// Single field element that binds the full ciphertext; emitted on-chain and
// recomputed by anyone who fetches the ciphertext from IPFS.
export function ciphertextDigest({ publicKey, cipherText }) {
  return Poseidon.hash([publicKey.x, publicKey.y, ...cipherText]);
}
