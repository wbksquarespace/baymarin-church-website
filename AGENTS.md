# BayMarin development instructions

- The Firebase Hosting source is `BayMarin_Firebase_Master_V36/public`. Preserve the approved design, real photographs, and existing navigation. Reuse the official checked-in BayMarin tree artwork. The Studio uses the text “Powered by BGM”.
- Keep public site changes separate from private Studio data. Customers may request changes. Only authorized BGM operators may approve structured publishing or release changes to website code.
- Verify identity and tenant membership server-side for every private operation. Keep privileged writes behind Cloud Functions. Keep credentials in Secret Manager or protected GitHub environments. Use the emulators for development data.
- Keep Planning Center, Church Center registrations, QuickBooks, giving, and financial integrations intact. Live configuration changes and production releases require explicit approval.
- Run the tests in the GitHub verification workflow. Verify forms, navigation, and playback in mobile and tablet layouts when changing the public site. Document integration blockers and distinguish local verification from deployed verification.
