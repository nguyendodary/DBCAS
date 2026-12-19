import { t, useLocale, i18n } from '../i18n'
import { Link } from 'react-router-dom'
import BrandLogo from '../components/BrandLogo'
import ThemeSelector from '../components/ThemeSelector'
import LanguageSelector from '../components/LanguageSelector'

// Public Privacy Policy route (/privacy-policy) linked from the landing page
// and Google OAuth Branding configuration.
export default function PrivacyPolicyPage() {
  useLocale()
  const sections = i18n.t('privacy.sections', { returnObjects: true })
  const items = Array.isArray(sections) ? sections : []

  return (
    <div className="min-h-screen bg-abyss text-ink">
      <header className="border-b border-edge bg-panel/70 backdrop-blur">
        <div className="mx-auto flex w-full max-w-[960px] flex-wrap items-center justify-between gap-4 px-5 py-4">
          <BrandLogo to={null} />
          <div className="flex flex-wrap items-center gap-2.5">
            <LanguageSelector />
            <ThemeSelector />
            <Link
              to="/login"
              className="rounded-lg border border-edge bg-surface px-3.5 py-2 text-sm font-semibold text-ink transition-colors hover:border-cyan-400/50 hover:text-accent"
            >
              {t('privacy.signIn')}
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[960px] px-5 py-10 sm:py-14">
        <div className="mb-8 space-y-2 border-b border-edge pb-6">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-accent hover:underline"
          >
            ← {t('privacy.backHome')}
          </Link>
          <h1 className="text-3xl font-extrabold tracking-tight text-ink sm:text-4xl">
            {t('privacy.title')}
          </h1>
          <p className="text-base text-sub">{t('privacy.subtitle')}</p>
          <p className="text-xs text-mute">{t('privacy.lastUpdated')}</p>
        </div>

        <div className="space-y-6">
          {items.map((item) => (
            <section
              key={item.heading}
              className="rounded-xl border border-edge bg-panel p-5 sm:p-6"
            >
              <h2 className="text-lg font-bold text-ink">{item.heading}</h2>
              <p className="mt-2.5 text-sm leading-relaxed text-sub sm:text-base">{item.body}</p>
            </section>
          ))}
        </div>
      </main>

      <footer className="mx-auto w-full max-w-[960px] border-t border-edge px-5 py-6 text-center text-sm text-mute">
        {t('landing.footer', { year: new Date().getFullYear() })}
      </footer>
    </div>
  )
}
