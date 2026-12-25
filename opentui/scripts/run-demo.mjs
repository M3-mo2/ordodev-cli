const [major, minor] = process.versions.node.split('.').map((part) => Number.parseInt(part, 10));
if (Number.isNaN(major) || major < 26 || (major === 26 && minor < 4)) {
  console.error(
    `OrdoDev OpenTUI spike requires Node >= 26.4.0 (found ${process.versions.node}). ` +
      'Bun is not required; use Node v26.15.1 (or newer 26.x).',
  );
  process.exit(1);
}

await import('./build.mjs');
await import('../dist-opentui/demo.mjs');
