import React, { createContext, useContext, useEffect, useState, ReactNode } from 'react';

type Language = 'zh' | 'en';
const LANGUAGE_STORAGE_KEY = 'guoyi_language';

interface LanguageContextType {
  language: Language;
  setLanguage: (lang: Language) => void;
  t: (zh: string, en: string) => string;
}

const LanguageContext = createContext<LanguageContextType | undefined>(undefined);

function initialLanguage(): Language {
  if (typeof window === 'undefined') return 'zh';
  const requested = new URLSearchParams(window.location.search).get('lang');
  if (requested === 'en' || requested === 'zh') return requested;
  try {
    return window.localStorage.getItem(LANGUAGE_STORAGE_KEY) === 'en' ? 'en' : 'zh';
  } catch {
    return 'zh';
  }
}

export const LanguageProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [language, updateLanguage] = useState<Language>(initialLanguage);

  useEffect(() => {
    document.documentElement.lang = language === 'en' ? 'en' : 'zh-CN';
    try { window.localStorage.setItem(LANGUAGE_STORAGE_KEY, language); } catch { /* 隐私模式仍可切换语言。 */ }
  }, [language]);

  const setLanguage = (lang: Language) => {
    updateLanguage(lang);
    // 若通过 ?lang=en 分享链接进入，手工切换后刷新也应保持新选择。
    const url = new URL(window.location.href);
    if (url.searchParams.has('lang')) {
      url.searchParams.set('lang', lang);
      window.history.replaceState(window.history.state, '', url);
    }
  };
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;

  return (
    <LanguageContext.Provider value={{ language, setLanguage, t }}>
      {children}
    </LanguageContext.Provider>
  );
};

export const useLanguage = () => {
  const context = useContext(LanguageContext);
  if (context === undefined) {
    throw new Error('useLanguage must be used within a LanguageProvider');
  }
  return context;
};
