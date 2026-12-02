import type { Locale } from "./locales";

// Navbar strings, shared by the desktop menu (Navbar.astro) and the mobile
// menu (MobileMenu.astro) so the two can't drift apart.
export interface NavbarText {
  // Mobile menu only: on desktop the logo is the way back to the landing.
  home: string;
  // Logo link's aria-label and hover tooltip (desktop and mobile navbar).
  goHome: string;
  culture: string;
  paris: string;
  calendar: string;
  about: string;
  // Opens the donation modal (href /donate as a fallback).
  donate: string;
  signIn: string;
  signOut: string;
  openMenu: string;
  search: string;
}

export const NAVBAR_TEXT: Record<Locale, NavbarText> = {
  ru: {
    home: "Главная",
    goHome: "На главную",
    culture: "Культура",
    paris: "Париж",
    calendar: "Календарь",
    about: "О проекте",
    donate: "Поддержать",
    signIn: "Войти",
    signOut: "Выйти",
    openMenu: "Открыть меню",
    search: "Поиск",
  },
  fr: {
    home: "Accueil",
    goHome: "Retour à l'accueil",
    culture: "Culture",
    paris: "Paris",
    calendar: "Calendrier",
    about: "À propos",
    donate: "Soutenir",
    signIn: "Se connecter",
    signOut: "Se déconnecter",
    openMenu: "Ouvrir le menu",
    search: "Rechercher",
  },
};
