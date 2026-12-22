# Smirk Wallet Firefox review

Extract this archive in a new directory and run the following command there.

```sh
bash build.sh /path/to/submitted-firefox.zip
```

The argument is the Firefox extension under review. A signed XPI is fine if its popup.js is unchanged. Keep the extension outside this directory. The final offline step reads the single public Trocador affiliate identifier embedded by Vite after matching the popup digest. It never runs the supplied code. The identifier is not stored in source. All extension code is built locally.

Use Linux with [Docker Engine](https://docs.docker.com/engine/install/ubuntu/). The build needs access to public package registries. No account, API keys, Git checkout or private repository is needed. The result is `output/firefox.zip`. Compare it to the submitted unsigned Firefox ZIP. Mozilla adds signature files when it signs an add-on.

## Architecture matters

The Rust compilation stage uses **linux/amd64**. The release compilers ran on x86-64 Linux. Native ARM builds produced different Rust binding names and WebAssembly bytes. On Ubuntu 24.04 ARM64 use [Docker's x86-64 emulation](https://docs.docker.com/build/building/multi-platform/#qemu) or an amd64 Docker builder. Allow extra time for emulation. Check that `docker run --rm --platform linux/amd64 debian:trixie-slim uname -m` prints x86_64. The Dockerfile selects that platform explicitly for Rust. The bindings and frontend run on Ubuntu 24.04 on the host architecture. The host's Node and Rust installations are unused.

The Dockerfile supplies Debian 13, clang and LLVM 19.1.7, Rust 1.97.1 with the wasm32-unknown-unknown target, wasm-bindgen 0.2.121, Node 24.14.0 and npm 11.9.0. The original release used Node 22.23.2 and npm 10.9.8. The locked dependencies are in source/Cargo.lock and source/package-lock.json.

## Verification

The complete extension source is in `source/`. Its README covers development builds. For this submitted release use the root script above. It compiles swap-core and smirk-wasm, generates both JavaScript bindings and runs the workspace Firefox build. No compiled wallet modules are supplied.

The public archive omits Git history and private build machine paths. `frontend.py` checks the source inventory and compiled bytes, creates local build evidence, and supplies the release commit, date and two original receipt hashes from `release.json` to the Vite build. Only build metadata changes in the container. It restores the two configuration files and checks source hashes again. It compares the exact output file list and every file hash with `outputs.json` before packing the ZIP and checking its SHA-256. A mismatch stops the build.
