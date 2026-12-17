import { Link } from 'react-router-dom';
import { useLanguage } from '../context/LanguageContext';

export function PrivacyPage() {
  const { t } = useLanguage();
  return (
    <main className="lugani-reading lugani-page space-y-6">
      <h1>{t('privacy_title')}</h1>
      <section aria-labelledby="privacy-account">
        <h2 id="privacy-account">{t('privacy_account_title')}</h2>
        <p>{t('privacy_account_body')}</p>
      </section>
      <section aria-labelledby="privacy-practice">
        <h2 id="privacy-practice">{t('privacy_practice_title')}</h2>
        <p>{t('privacy_practice_body')}</p>
      </section>
      <section aria-labelledby="privacy-community">
        <h2 id="privacy-community">{t('privacy_community_title')}</h2>
        <p>{t('privacy_community_body')}</p>
      </section>
      <section aria-labelledby="privacy-requests">
        <h2 id="privacy-requests">{t('privacy_requests_title')}</h2>
        <p>{t('privacy_requests_body')}</p>
        <Link className="btn-secondary mt-3" to="/account-deletion">{t('deletion_page_title')}</Link>
      </section>
      <Link className="btn-secondary" to="/">{t('privacy_return')}</Link>
    </main>
  );
}
