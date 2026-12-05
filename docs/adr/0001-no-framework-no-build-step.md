# 1. No framework and no build step

## Context

hushaut is a small app for two people. It must run on a small machine, be easy
to audit, and still work in five years without a toolchain upgrade. A framework
and a bundler bring a large tree of dependencies that need updates and that
can carry vulnerabilities.

## Decision

The server is plain Node with `node:http`. Pages are strings built by small
functions. Browser code is plain files in `public/`. There is no build step,
and the runtime has no dependency. Development tools (eslint, c8) are the only
packages.

## Consequences

- The image is Node plus the source. Nothing is compiled.
- Less is given for free: routing, escaping and security headers are written
  by hand and need tests.
- Updates come down to Node and three development tools.
- If a feature ever needs a library, this record is where to argue for it.
