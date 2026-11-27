FROM debian:bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates \
      chromium \
      fonts-liberation \
 && rm -rf /var/lib/apt/lists/*
ENV HOME=/tmp \
    XDG_CACHE_HOME=/tmp \
    XDG_CONFIG_HOME=/tmp
WORKDIR /workspace
CMD ["sleep", "infinity"]
