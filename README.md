# Librora extensions

Signed extension repository for the Librora Android app. This repository
holds the extension sources (manifest.json plus main.js, one folder per
source). It holds no ZIP files and no index: CI packages the sources,
signs the index, and publishes both as GitHub Release assets.

## Index

Add this repository in Librora under Settings > Sources using the index URL:

https://github.com/GoldRift/Librora-extensions/releases/latest/download/index.json

That URL always resolves to the newest release. Each release is tagged
v<newest package version> by the workflow in .github/workflows/release.yml
and contains:

- index.json: the signed envelope (payload, keyId, signature, publicKey)
- <ID>-<version>.librora-source.zip per source, listed in the signed payload
  with its download URL, byte size, and SHA-256

ZIP entries are sorted (main.js, manifest.json) with a fixed timestamp, so
rebuilds of unchanged sources are byte-identical.

## Signing key

- keyId: official-1
- Public key fingerprint (SHA-256 of the DER public key, lowercase hex):
  6eeaa14df14864525fd9327b5351e0a925c710188501459a6decc5b84d2842b7

The private key is not in this repository. CI reads it from the repository
secret LIBRORA_EXTENSIONS_PRIVATE_KEY_PEM (PEM) and refuses to publish
without it. Re-signing must reuse the same key and keyId, otherwise
installed apps will not trust the update.

Never commit private keys, ZIP files, or generated index files to this
repository. dist/ build output is gitignored.
