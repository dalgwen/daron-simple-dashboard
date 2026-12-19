FROM rust:1-bookworm

RUN dpkg --add-architecture arm64 \
    && apt-get update \
    && mkdir -p /tmp/arm64-apt/archives/partial \
    && touch /tmp/arm64-apt/status \
    && apt-get \
        -o APT::Architecture=arm64 \
        -o Dir::State::status=/tmp/arm64-apt/status \
        -o Dir::Cache::archives=/tmp/arm64-apt/archives \
        install --download-only --no-install-recommends -y \
            libayatana-appindicator3-dev \
            libgtk-3-dev \
            librsvg2-dev \
            libwebkit2gtk-4.1-dev \
            libxdo-dev \
    && mkdir -p /opt/arm64-sysroot \
    && for package in /tmp/arm64-apt/archives/*.deb; do \
        dpkg-deb --extract "$package" /opt/arm64-sysroot; \
    done \
    && rm -rf /tmp/arm64-apt \
    && apt-get install --no-install-recommends -y \
        build-essential \
        cmake \
        file \
        g++-aarch64-linux-gnu \
        gcc-aarch64-linux-gnu \
        patchelf \
        perl \
        pkg-config \
    && perl -MFile::Find -e '$r = shift; find({ no_chdir => 1, wanted => sub { return unless -l $_; $t = readlink($_); return unless $t =~ m{^/}; $p = "$r$t"; return unless -e $p; unlink($_) && symlink($p, $_) or die "cannot rewrite $_: $!\n"; } }, $r)' /opt/arm64-sysroot \
    && rm -rf /var/lib/apt/lists/* \
    && rustup target add aarch64-unknown-linux-gnu

WORKDIR /work

ENV CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER=aarch64-linux-gnu-gcc \
    CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_RUSTFLAGS=-Clink-arg=--sysroot=/opt/arm64-sysroot \
    CC_aarch64_unknown_linux_gnu=aarch64-linux-gnu-gcc \
    CFLAGS_aarch64_unknown_linux_gnu=--sysroot=/opt/arm64-sysroot \
    CXX_aarch64_unknown_linux_gnu=aarch64-linux-gnu-g++ \
    CXXFLAGS_aarch64_unknown_linux_gnu=--sysroot=/opt/arm64-sysroot \
    AR_aarch64_unknown_linux_gnu=aarch64-linux-gnu-ar \
    BINDGEN_EXTRA_CLANG_ARGS_aarch64_unknown_linux_gnu=--sysroot=/opt/arm64-sysroot \
    PKG_CONFIG_LIBDIR_aarch64_unknown_linux_gnu=/opt/arm64-sysroot/usr/lib/aarch64-linux-gnu/pkgconfig:/opt/arm64-sysroot/usr/lib/pkgconfig:/opt/arm64-sysroot/usr/share/pkgconfig \
    PKG_CONFIG_SYSROOT_DIR_aarch64_unknown_linux_gnu=/opt/arm64-sysroot

CMD ["bash"]