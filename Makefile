.PHONY: reload reload-app reload-extension
reload: reload-app
	node scripts/reload.cjs extension

reload-app:
	node scripts/reload.cjs app

reload-extension:
	node scripts/reload.cjs extension
