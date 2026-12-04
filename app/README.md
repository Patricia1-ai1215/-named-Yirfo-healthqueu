# YirfoHealthQueue — Flutter app

Status: **waiting for the screen designs** (the designer sends maquettes; the API
is already running — see the root README).

What is already decided by the cahier des charges (section 11) and will be
ported from the earlier scaffold as soon as screens arrive:

- Clean Architecture, feature-first: `features/<name>/{domain,data,presentation}`
- BLoC/Cubit per feature with `bloc_test` + `mocktail`
- dio + auth interceptor (refresh safe under concurrency), get_it composition root,
  go_router guard driven by AuthBloc
- tokens in flutter_secure_storage; API URL via `--dart-define`
- themes: system/light/dark with `QueueColors` ThemeExtension (section 20)
