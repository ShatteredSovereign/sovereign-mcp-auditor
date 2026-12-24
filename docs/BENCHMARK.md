# Benchmarks

Reproducible throughput benchmarks live in `scripts/benchmark.mjs`.

Run locally:

```bash
npm run compile
npm run benchmark
```

## Measured Baseline (Node.js 22, Linux x64)

| Workload | Elapsed | Throughput |
|---|---|---|
| `lintToolDefinitions` (50 tools x 200) | 18.4 ms | 10,870 ops/s |
| `scanSource` (80 lines x 500) | 24.1 ms | 20,747 ops/s |
| `parseTomlSubset` (90 lines x 500) | 14.6 ms | 34,247 ops/s |
