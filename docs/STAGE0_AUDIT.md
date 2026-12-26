invokes the system FFmpeg 7.1.5 / FFprobe binaries directly with argument-array subprocess
calls (never shell strings), which fulfils the same role in this codebase; the Rust plugin
itself is not a runtime dependency.
