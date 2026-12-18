import type { Locale } from "./locale.js";
const fa: Record<string, string> = {
  "First-Run Setup": "راه‌اندازی اولیه",
  "Welcome to the AI Code Review Platform. To begin, create your initial root Administrator account.": "به پلتفرم بررسی کد خوش آمدید. برای شروع، حساب مدیر اصلی را بسازید.",
  "This initial account has system-wide permissions (ADMIN) to configure AI models, invite team members, and manage repository projects.": "این حساب دسترسی مدیر (ADMIN) دارد و می‌تواند مدل‌ها را تنظیم کند، اعضای تیم را دعوت کند و پروژه‌ها را مدیریت کند.",
  "Full Name": "نام و نام خانوادگی",
  "Administrator Email / Username": "ایمیل مدیر",
  "Password (min. 8 characters)": "رمز عبور (حداقل ۸ نویسه)",
  "Confirm Password": "تکرار رمز عبور",
  "Initializing System...": "در حال راه‌اندازی…",
  "Complete Setup & Sign In": "پایان راه‌اندازی و ورود",
  "Please enter your full name.": "نام کامل را وارد کنید.",
  "Please enter a valid email address.": "یک ایمیل معتبر وارد کنید.",
  "Password must be at least 8 characters.": "رمز عبور باید حداقل ۸ نویسه داشته باشد.",
  "Passwords do not match.": "رمزهای عبور یکسان نیستند.",
  "Failed to initialize system administrator.": "ساخت حساب مدیر انجام نشد.",
  "Sign In to AI Review": "ورود به بررسی کد",
  "Enter your account credentials to access your code reviews and repositories.": "برای دیدن بررسی‌ها و مخزن‌ها وارد حساب شوید.",
  "Email or Username": "ایمیل یا نام کاربری",
  "Password": "رمز عبور",
  "Authenticating...": "در حال ورود…",
  "Sign In": "ورود",
  "Please provide both email/username and password.": "ایمیل یا نام کاربری و رمز عبور را وارد کنید.",
  "Failed to sign in. Please verify your credentials.": "ورود انجام نشد. اطلاعات حساب را بررسی کنید.",
};
export function authText(text: string, locale: Locale): string {
  return locale === "fa" ? fa[text] ?? text : text;
}
