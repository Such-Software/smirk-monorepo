FROM --platform=linux/amd64 debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS rust
ENV DEBIAN_FRONTEND=noninteractive TZ=UTC
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential git curl ca-certificates pkg-config libssl-dev python3 xz-utils zip \
    clang-19=1:19.1.7-3+b1 llvm-19=1:19.1.7-3+b1
RUN useradd -m -d /opt/smirk-build builder
ENV HOME=/opt/smirk-build
USER builder
WORKDIR /opt/smirk-build
RUN curl -fsSL https://static.rust-lang.org/rustup/dist/x86_64-unknown-linux-gnu/rustup-init -o rustup-init && \
    chmod +x rustup-init && ./rustup-init -y --profile minimal --default-toolchain 1.97.1 --target wasm32-unknown-unknown
ENV PATH=/opt/smirk-build/.cargo/bin:/usr/local/bin:/usr/bin:/bin
COPY --chown=builder:builder source/ source/
COPY --chown=builder:builder compile.sh frontend.py inputs.json ./
RUN python3 frontend.py check && bash compile.sh

FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive TZ=UTC
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential git curl ca-certificates pkg-config libssl-dev python3 xz-utils zip
RUN case "$(uname -m)" in \
      aarch64) arch=arm64; sha=e7adfca03d9173276114a6f2219df1a7d25e1bfd6bbd771d3f839118a2053094 ;; \
      x86_64) arch=x64; sha=41cd79bb7877c81605a9e68ec4c91547774f46a40c67a17e34d7179ef11729df ;; \
      *) echo 'Unsupported build host' >&2; exit 1 ;; esac && \
    curl -fsSL "https://nodejs.org/dist/v24.14.0/node-v24.14.0-linux-$arch.tar.xz" -o /tmp/node.tar.xz && \
    echo "$sha  /tmp/node.tar.xz" | sha256sum -c - && \
    tar -C /usr/local -xJf /tmp/node.tar.xz --strip-components=1 && node -v && npm -v
RUN usermod -d /opt/smirk-review ubuntu && install -d -o ubuntu -g ubuntu /opt/smirk-review
ENV HOME=/opt/smirk-review
USER ubuntu
WORKDIR /opt/smirk-review
ENV PATH=/opt/smirk-review/.cargo/bin:/usr/local/bin:/usr/bin:/bin
RUN curl -fsSL https://sh.rustup.rs -o rustup.sh && \
    sh rustup.sh -y --profile minimal --default-toolchain 1.97.1 && \
    cargo install --locked wasm-bindgen-cli --version 0.2.121
COPY --chown=ubuntu:ubuntu source/ source/
COPY --chown=ubuntu:ubuntu frontend.py inputs.json outputs.json source-manifest.json release.json ./
RUN python3 frontend.py check && cd source && npm ci --no-fund --no-audit
COPY --from=rust /opt/smirk-build/source/target/wasm32-unknown-unknown/release/swap_core.wasm /tmp/
COPY --from=rust /opt/smirk-build/source/target/wasm32-unknown-unknown/release/smirk_wasm.wasm /tmp/
RUN cd source && wasm-bindgen --target web --out-name swap_core --out-dir target/product /tmp/swap_core.wasm && \
    wasm-bindgen --target no-modules --out-name smirk_wasm --out-dir crates/smirk-wasm/pkg /tmp/smirk_wasm.wasm && \
    node crates/smirk-wasm/postprocess.mjs
CMD ["bash", "-ec", "cat > /tmp/submission.zip && python3 frontend.py /tmp/submission.zip"]
