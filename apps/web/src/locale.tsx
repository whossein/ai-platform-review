import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

export type Locale = "en" | "fa";
export const direction = (locale: Locale) => locale === "fa" ? "rtl" : "ltr";
export const parseLocale = (value: string | null): Locale => value === "fa" ? "fa" : "en";
const key = "ai-review-ui-locale";
const LocaleContext = createContext<{ locale: Locale; setLocale: (locale: Locale) => void }>({ locale: "en", setLocale: () => {} });

export function LocaleProvider({ children }: { children: ReactNode }) {
  const [locale, setLocale] = useState<Locale>(() => {
    try { return parseLocale(localStorage.getItem(key)); } catch { return "en"; }
  });
  useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dir = direction(locale);
    try { localStorage.setItem(key, locale); } catch { /* Storage may be unavailable. */ }
  }, [locale]);
  useEffect(() => {
    const sync = (event: StorageEvent) => { if (event.key === key || event.key === null) setLocale(parseLocale(event.newValue)); };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  return <LocaleContext.Provider value={{ locale, setLocale }}>{children}</LocaleContext.Provider>;
}

export const useLocale = () => useContext(LocaleContext);
export function LocaleSelect() {
  const { locale, setLocale } = useLocale();
  return <label className="locale-select"><span>{locale === "fa" ? "زبان" : "Language"}</span>
    <select aria-label={locale === "fa" ? "زبان" : "Language"} value={locale} onChange={e => setLocale(parseLocale(e.target.value))}>
      <option value="en" lang="en">English</option><option value="fa" lang="fa">فارسی</option>
    </select>
  </label>;
}
