# hushaut: Node and the source. No build step and no runtime dependency.
#
# The base is pinned by digest; Dependabot moves digest and tag together.
FROM docker.io/library/node:26-bookworm-slim@sha256:c54438ba7af5c051f986abcbd084d07111a0c442343f3c27941806a4dddcb57c

# The one persistent place the program writes. A mounted volume replaces it.
RUN mkdir /data && chown node:node /data

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && rm -rf /root/.npm /tmp/*
COPY bin ./bin
COPY src ./src
COPY public ./public

ARG COMMIT=unknown
ENV NODE_ENV=production \
    HUSHAUT_COMMIT=${COMMIT} \
    DATA_DIR=/data

USER 1000:1000
EXPOSE 8080 8081
ENTRYPOINT ["node", "--disable-warning=ExperimentalWarning", "bin/hushaut.mjs"]
CMD ["web"]
