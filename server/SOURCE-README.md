# Azar Remote relay source

Copyright (C) JimMarley420 and contributors.

The original relay code is licensed under GNU AGPL v3.0 only. See LICENSE.txt.
Dependencies retain their respective licenses.

This archive contains the supported relay source and build inputs from the
same image that serves it. Historical server implementations, Git history,
deployment credentials and runtime configuration are not included.

Build the container from this directory:

```sh
docker build -t azarremote-relay .
docker run --rm -p 127.0.0.1:4051:4051 \
  -e V2_ALLOWED_ORIGINS=chrome-extension://bkohdheeooefhmnfchndkfojinokmhjc \
  azarremote-relay
```

For local development without Docker, use Node.js 22, run `npm ci` and
`npm start`. The relay listens on 127.0.0.1:4051 by default.

The source download at /source can be enabled on a reviewed container
with V2_SOURCE_DOWNLOAD=true. Production requires a TLS reverse proxy;
do not expose an unreviewed relay to untrusted clients.

Project: https://github.com/JimMarley420/azar-tools
