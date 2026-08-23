# Voice-to-Project Memory Brief

Date: 2026-08-23

## Positioning

This product is a voice-to-project-memory layer for AI builders.

A spoken thought becomes structured project context that AI coding agents can retrieve, reuse, or act on later.

## Current boundary

- Available now: text capture/storage and the ContextEngine MCP server.
- Future client work: recorder, audio storage/upload, transcription, and mobile UI.
- Not promised here: automatic voice capture or working iOS integration.

## Target user

- AI builders working on one project across multiple coding sessions.
- Developers who want a spoken thought turned into reviewable project context instead of disappearing into a chat thread.
- Agent users who care about retrieval later, not just note-taking now.

## Core flow

1. Capture a spoken thought as text in a client.
2. Store the text as structured project context.
3. Expose that context through MCP tools and resources.
4. Let an AI coding agent retrieve, search, or act on the stored context later.

## MVP scope

- Text capture/storage.
- MCP read, search, and patch workflows.
- Reviewable project-context files.
- Skill surfaces that help agents find, capture, and maintain reusable context.

## Non-goals

- Recorder implementation.
- Audio storage or upload.
- Speech-to-text/transcription implementation.
- Mobile or iOS UI.
- Automatic background voice capture.
- A broad team-knowledge platform or enterprise knowledge graph.

## Validation criteria

- A captured thought can be stored as text and retrieved through MCP.
- An agent can reuse the stored context in a later session.
- Repo copy, package metadata, and skill-facing docs all state the same boundary.
- No public copy claims automatic voice capture or shipped mobile integration.
