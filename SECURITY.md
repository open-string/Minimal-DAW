# Security and privacy

## Report a concern

Use [private vulnerability reporting](https://github.com/open-string/Minimal-DAW/security/advisories/new) if enabled. If unavailable, open a public issue asking for a private contact and omit sensitive details. Describe the affected commit, platform, impact and a minimal reproduction using synthetic data in private. Remove tokens, project paths, recordings, device IDs and plugin state.

Start with the latest default branch. There is no published support or backport schedule for older snapshots.

## Run the studio locally

- The server listens on loopback by default. It can read and change files with the launching user's permissions. Treat access as access to your local studio. Keep the port private and avoid tunnels, proxies and shared machines.
- Open trusted projects and scan trusted plugin bundles. Scanning and playback run native code. A separate helper process is not a security sandbox.
- Grant microphone and MIDI access only when needed. Importing media can copy source files into the project, including a video's original sound. Check recordings before sharing a folder.
- Project manifests and assets are stored on disk. The studio keeps recent paths and service metadata under `~/.minimal-daw/` by default. Browser preferences are stored for the local origin. Temporary renders, logs and reports may contain paths and device information.
- A connected agent can read project snapshots, use editing tools, trigger transport and request exports. Review tool permissions and the client/provider's retention settings. A local server does not determine what an external agent or plugin sends to its provider.
- For concurrent editing use one server and revision preconditions. Back up important work before using automation. Avoid independent writers to a shared project folder.

See [third-party notices and media rights](THIRD_PARTY_NOTICES.md) before distribution.
