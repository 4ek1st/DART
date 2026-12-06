## Smoother Following updates

- Following sends only changed artwork records from its background worker. Large feeds can update while keeping existing cards and their loaded media details.
- Requests for the same feed revision share one worker job. A late reply cannot replace the results after a rating change.
- Date and Random order, New indicators, and artwork grouping still use the full feed.
