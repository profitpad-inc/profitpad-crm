// Properties shown elsewhere on a record's page (builder, answers, link and
// signing cards) rather than as raw values. The record page leaves them out of
// its property list, and phone cards on tables leave them out too.
export const HIDDEN_PROPS: Record<string, string[]> = {
  forms: ['definition', 'slug'],
  quotes: ['public_key', 'slug', 'signing_fields', 'signed_fields', 'customer_signature', 'countersigner_signature'],
  invoices: ['public_key', 'slug'],
  form_submissions: ['summary', 'submission_values'],
  booking_pages: ['public_key', 'slug', 'availability', 'timezone', 'form_before_id', 'form_after_id', 'duration_minutes', 'duration_options', 'co_hosts', 'co_hosts_unchecked'],
  files: ['public_token', 'storage_key'],
  views: ['icon', 'draft_source', 'draft_queries', 'source', 'queries'],
  email_campaigns: ['audience'],
  // the list page's member columns (pages/ListPage.tsx); its filters show as JSON
  lists: ['member_columns'],
  // the Preview tab (EmailTemplateCard)
  email_templates: ['body'],
  // played from CallRecording
  calls: ['twilio_sid', 'recording_sid'],
  emails: ['reply_token'],
  sms_messages: ['media', 'signal_message_id'],
  // the editor cards (DocumentTemplateEditor, AutomationCard, LandingPageCard)
  // fetch and show these themselves; this list only hides the raw values
  document_templates: ['draft_source', 'draft_queries', 'source', 'queries'],
  automations: ['draft_source', 'source', 'draft_queries', 'queries', 'draft_config', 'config', 'draft_handoff', 'handoff'],
  landing_pages: ['draft_html', 'html']
};
