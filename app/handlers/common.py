from aiogram import Router, F
from aiogram.filters import CommandStart, Command
from aiogram.types import CallbackQuery, Message
from aiogram.fsm.context import FSMContext
from app.services.auth_service import is_user_registered, get_user_role
from app.keyboards.reply import get_main_reply_keyboard
from app.config import WEBAPP_URL

router = Router()

@router.message(CommandStart())
@router.message(Command("menu"))
@router.message(F.text == "منو")
async def command_start_handler(message: Message, state: FSMContext) -> None:

    await state.clear()
    user_id = message.from_user.id if message.from_user else None

    if not is_user_registered(user_id):
        await message.answer("⛔ شما اجازه دسترسی به این ربات را ندارید.")
        return

    first_name = message.from_user.first_name if message.from_user else "عزیز"
    role = get_user_role(user_id) or "کاربر"
    role_badges = {
        "admin": "👑 مدیر کل",
        "manager": "💼 مدیر تیم",
        "member": "👤 عضو تیم",
        "guest": "🌿 مهمان"
    }
    badge = role_badges.get(role, "👤 کاربر")

    welcome_text = (
        f"سلام <b>{first_name}</b>، به ربات <b>نوشن‌یار</b> خوش اومدی! 🌿\n"
        f"🏷 <b>سطح دسترسی شما:</b> <code>{badge}</code>\n\n"
        "برای مدیریت روزمرگی، عادت‌ها و فعالیت‌های معنوی می‌توانید از <b>مینی‌اپ اختصاصی</b> یا دکمه‌های زیر استفاده کنید."
    )
    
    inline_kb = None
    if WEBAPP_URL:
        from aiogram.types import InlineKeyboardMarkup, InlineKeyboardButton, WebAppInfo
        inline_kb = InlineKeyboardMarkup(inline_keyboard=[
            [InlineKeyboardButton(text="🚀 باز کردن مینی‌اپ نوشن‌یار", web_app=WebAppInfo(url=WEBAPP_URL))]
        ])

    await message.answer(
        welcome_text,
        reply_markup=inline_kb or get_main_reply_keyboard(user_id),
        parse_mode="HTML"
    )
    # Also ensure the persistent reply keyboard is sent if inline_kb was sent
    if inline_kb:
        await message.answer("منوی دسترسی سریع:", reply_markup=get_main_reply_keyboard(user_id))

@router.message(F.text == "ℹ️ راهنما")
@router.message(Command("help"))
async def help_handler(message: Message) -> None:
    user_id = message.from_user.id if message.from_user else None
    if not is_user_registered(user_id):
        await message.answer("⛔ شما اجازه دسترسی به این ربات را ندارید.")
        return

    text = (
        "💡 <b>راهنمای استفاده از نوشن‌یار:</b>\n\n"
        "۱. <b>📊 گزارش و کارکردها:</b> مشاهده سوابق قبلی، فیلتر بازه زمانی/شخص، ویرایش و حذف رکوردها.\n"
        "۲. <b>🌱 مینی‌اپ:</b> مدیریت روزمرگی، عادت‌های روزانه و فعالیت‌های معنوی.\n"
        "۳. در صورت بروز هرگونه خطا یا نیاز به پشتیبانی با ادمین در ارتباط باشید."
    )
    await message.answer(text, parse_mode="HTML")


@router.callback_query(F.data == "calendar_noop")
async def acknowledge_calendar_label(callback: CallbackQuery) -> None:
    await callback.answer()
