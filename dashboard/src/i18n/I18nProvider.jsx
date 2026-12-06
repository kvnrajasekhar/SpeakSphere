import React, { createContext, useContext, useState } from 'react';

const I18nContext = createContext(null);
export function I18nProvider({ children }) {
  const [language, setLanguage] = useState('en');
  return <I18nContext.Provider value={{ language, setLanguage }}>{children}</I18nContext.Provider>;
}
export const useI18n = () => useContext(I18nContext);
