# 3. The Access token is checked in the app, with its own allow list

## Context

Cloudflare Access signs people in and sends a signed token with each request.
If the app trusted the tunnel alone, a misconfigured policy or a request that
reaches the pod another way would let anyone in.

## Decision

The app verifies the RS256 token itself with `node:crypto`: signature,
issuer, audience, expiry and e-mail claim. Keys come from the team's
certificate endpoint, are cached for an hour and are fetched again, at most
once a minute, when a token names an unknown key. An answer that holds no
usable RSA key, or is larger than 64 KiB, is refused and the keys already held
stay in use. The app also keeps its own
allow list in `ALLOWED_EMAILS`. A token for an address outside it gets 403.
Refusals are logged with the reason and never with the token or the address.
`AUTH_MODE=none` exists for a laptop. It listens on loopback only, unless
`INSECURE_NO_SIGN_IN=1` says otherwise, and it says so in the log.

## Consequences

- A misconfigured Access policy alone does not let a stranger in.
- The app needs outbound HTTPS to Cloudflare for the keys.
- Adding a person means changing the Access policy and `ALLOWED_EMAILS`.
