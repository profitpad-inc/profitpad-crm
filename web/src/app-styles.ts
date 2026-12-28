// Every stylesheet of the app, in the order they apply, in one file that loads
// with the app. The pages' code loads page by page (lib/pages.tsx); styles that
// came along with it would apply in the order the pages were opened, and rules
// of equal weight would then win or lose by chance. A new stylesheet goes here
// too, at the end unless it has to come before another.
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import 'flatpickr/dist/flatpickr.min.css'; // before styles.css, which overrides it
import './styles.css';
import './date-picker.css';
import './kit.css';
import './lib/text-complete.css';
import './settings-access.css';
import './nav.css';
import './home.css';
import './advanced-filters.css';
import './components/call-dock.css';
import './lists.css';
import './create-panel.css';
import './import.css';
import './table.css';
import './editors.css';
import './components/form-builder.css';
import './components/survey-results.css';
import './booking.css';
import './components/video-player.css';
import './components/sms-thread.css';
import './components/automation-card.css';
import './html-editor.css';
import './email.css';
import './components/emoji-picker.css';
import './components/photo-viewer.css';
import './record.css';
import './components/email-composer.css';
import './components/setup-steps.css';
import './pages/calling-settings.css';
import './settings.css';
import './settings-workspace.css';
import './components/rich-text.css';
import './record-panel.css';
import './scanner.css';
