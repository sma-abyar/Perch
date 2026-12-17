# Perch

A planned Windows companion for OpenCode Desktop 2.6. Watch five sessions in a single corner of the screen and review permission requests without losing your place.

**Status** · Implementation brief and read-only compatibility probe. No desktop binary yet.

- [Build instructions for DeepSeek](DEEPSEEK.md)
- [Implementation plan and acceptance tests](PLAN.md)
- [Card design and interaction states](DESIGN.md)

With the OpenCode background service running, run `pwsh -NoProfile -File ./scripts/probe.ps1` from the repository root. Supply `-Cli <absolute-path>` for a custom installation. The probe prints version and schema checks only. It never submits a reply.

Inspired by [OpenCode Island](https://github.com/hamzasoussi53/opencode-island) and [Eli Akuratli’s agent run status card shared by Marked](https://x.com/trymarked/status/2124218082876858752). Independent project. No affiliation with OpenCode or the designers.
