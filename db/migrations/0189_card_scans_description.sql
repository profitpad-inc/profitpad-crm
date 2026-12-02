-- The card_scans object's description says which scans count. AI chats read
-- it from list_objects before anything else, and asked "what's the last
-- business card scanned" they took the newest scan, which had never been
-- saved (the same card scanned again after its contact existed), and offered
-- to create a contact that was already there. A scan that was never saved
-- (saved_as empty) is a log line, not a card anyone kept.
-- Only the stock description is replaced: one someone wrote is kept.

update meta.pc_0001
   set description = 'Business cards read by the card scanner: reader, tokens, estimated cost and outcome. '
     || 'A scan saved as a contact has saved_as set and is associated with that contact. '
     || 'A scan with saved_as empty was never saved (abandoned, or the same card scanned again after its contact existed): '
     || 'leave those out when asked about scanned cards, such as the last card scanned (filter saved_as has_property), '
     || 'unless the user asks about unsaved scans or scanner usage and cost.'
 where api_name = 'card_scans'
   and description = 'Business cards read by the card scanner: reader, tokens, estimated cost and outcome';
