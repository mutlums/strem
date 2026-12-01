FROM node:22-alpine
# Automatic subtitle sync: ffmpeg/ffprobe read the video, alass lines the subtitle up
# (static release binary from github.com/kaegi/alass, checksum pinned).
ARG ALASS_URL=https://github.com/kaegi/alass/releases/download/v2.0.0/alass-linux64
ARG ALASS_SHA256=7bd0b9ae7e035d3ba940eacffb21243614df36231d47f21f0b4ce42001ab7fcd
RUN apk add --no-cache ffmpeg \
 && wget -q -O /usr/local/bin/alass "$ALASS_URL" \
 && echo "$ALASS_SHA256  /usr/local/bin/alass" | sha256sum -c - \
 && chmod 755 /usr/local/bin/alass
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY assets ./assets
ENV NODE_ENV=production
EXPOSE 7010
CMD ["node", "--env-file=/config/seedbox.env", "src/server.js"]
