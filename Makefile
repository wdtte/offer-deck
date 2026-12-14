.PHONY: app run preview test reload reload-app reload-extension reload-connector

app:
	sh package-mac.sh --release

run: app
	open "$(CURDIR)/Applyst.app"

preview:
	npm run preview

test:
	npm run typecheck
	node tests/extension.cjs
	node --experimental-strip-types tests/job-tools.cjs
	cargo test --locked

reload: reload-app
	node scripts/reload.cjs extension

reload-app:
	node scripts/reload.cjs app

reload-extension:
	node scripts/reload.cjs extension

reload-connector:
	node scripts/reload.cjs connector
