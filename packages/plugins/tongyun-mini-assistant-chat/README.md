# Tongyun mini assistant chat

Minimal floating assistant presentation for WorkDSH Desktop.

- The carrier owns the floating ball, the second `BrowserWindow`, and the persisted floating-ball preference.
- This package only runs on the `#workdsh-mini` surface.
- It keeps the official Conversation, replaces the header, hides the desktop sidebar/right panel, trims the composer, and reuses one durable assistant Session.
- In the main workbench window it adds a `settings.general.item` row that toggles the floating ball through the carrier bridge, and relays the running-session count to the ball.

The package is a client-only feature; its Host half exposes `workdshTongyunMiniAssistantChat` so the packaged Host smoke test can verify the plugin was started.
