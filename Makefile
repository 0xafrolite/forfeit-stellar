.PHONY: test build-contract demo deploy-testnet web web-build

# Contract unit tests
test:
	cd contracts/forfeit && cargo test

# Build contract WASM (release). soroban-sdk 30 requires the Stellar CLI
# builder; plain `cargo build --target wasm32v1-none` is refused by its
# build script. Needs stellar CLI on PATH (~/.cargo/bin).
build-contract:
	cd contracts/forfeit && stellar contract build

# Full live testnet demo: fund accounts, deploy, create, join x4, check-ins, fail 1, settle
demo:
	cd scripts && npm install --silent && node demo.mjs

deploy-testnet: demo

# Web app dev server
web:
	cd web && npm install && npm run dev

web-build:
	cd web && npm install && npm run build
