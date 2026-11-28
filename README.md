# CryptoChart

Статический криптовалютный график в стиле TradingView на HTML/CSS/JavaScript.

## Запуск локально

1. Распакуйте проект.
2. Откройте папку через локальный сервер (например, VS Code Live Server).
3. Откройте `index.html` через `http://localhost`, а не `file://`.

Данные свечей загружаются из публичного Binance REST API. В браузере может потребоваться доступ к `api.binance.com`.

## Подключение Supabase

1. Создайте проект на https://supabase.com.
2. В SQL Editor выполните содержимое `supabase.sql`.
3. В Supabase откройте Project Settings → API.
4. Скопируйте Project URL и anon/publishable key.
5. В `app.js` замените:
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
6. Включите Email provider в Authentication → Providers.

Рисунки сохраняются в `public.chart_drawings` как JSONB. Включён RLS: каждый пользователь может читать и менять только собственные записи. Используйте только публичный anon/publishable key в браузере. **Никогда не размещайте `service_role` key на клиенте.**

Без настройки Supabase проект работает в гостевом режиме и сохраняет рисунки в localStorage браузера.

## Публикация на GitHub Pages

Загрузите файлы `index.html`, `styles.css`, `app.js`, `supabase.sql`, `README.md` в корень репозитория. Затем откройте Settings → Pages, выберите Deploy from a branch → `main` → `/ (root)` и сохраните.

## Реализовано

- Свечи Binance и объёмы.
- Выбор пары и интервала.
- Горизонтальная линия, трендовая линия, луч, прямоугольная зона.
- Цвет рисунка, список объектов, удаление и отмена последнего рисунка.
- Email/password авторизация Supabase.
- Автозагрузка и сохранение рисунков на пользователя, торговую пару и таймфрейм.

## Ограничения прототипа

Это стартовая версия, а не полный аналог TradingView. Нет Pine Script, индикаторов, биржевых ордеров, мультиоконности и серверной потоковой ленты. Для production-версии рекомендуется добавить WebSocket Binance, инструменты редактирования/перетаскивания рисунков и полноценные тесты.
