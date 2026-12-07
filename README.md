# ODIS

Голосовой планировщик задач и заметок для iPhone (PWA). Открыть в Safari: https://gavrishinigor.github.io/Odis/ → «Поделиться» → «На экран Домой». Текущие задачи видны в «Сегодня», будущие — в «Ближайшие дни». Невыполненное переносится на сегодня.

- «+» → микрофон: нажмите ещё раз, чтобы закончить запись. Для расшифровки: шестерёнка → «Мозг (ИИ)» → включить, дать согласие и сохранить свой ключ. У ProxyAPI модель распознавания по умолчанию — `openai/gpt-4o-mini-transcribe`. Без ключа эта же кнопка открывает поле ввода: диктуйте через микрофон клавиатуры iPhone или пишите текстом.
- Простые фразы разбираются прямо на телефоне: «Купи молоко» → «Дом»; «Завтра в девять утра отправь смету» → «Работа». Если папка неясна — запись во «Входящих». Папку можно указать в речи («в папку Работа») или изменить в карточке. «Заметка в папку Работа: сверить размеры завтра» сохраняет текст без назначения срока и не создаёт событие в Календаре.
- Сложные фразы и запись микрофона ODIS могут отправляться провайдеру только если ИИ включён и дано согласие. Ключ хранится на устройстве. После расшифровки сортировка по папкам локальная.
- Данные лежат в браузере телефона (localStorage). Сервера нет. Резервная копия — в настройках.

Без сборки: HTML + CSS + JS-модули. Тесты: `npm test` (Node 22+).
Локально: `python3 -m http.server 8080` → http://localhost:8080 (service worker на localhost выключен, включить: `?sw=1`).
Иконки: `python3 tools/make-icons.py`.

## Google Календарь (по желанию)

Задачи можно отправлять в Google Календарь событиями с напоминанием — уведомления на iPhone присылает приложение «Google Календарь». Сервера нет: вход через Google Identity Services прямо в браузере, доступ только `calendar.events.owned`.

Один раз нужно создать свой OAuth Client ID (названия пунктов — как в документации Google; если консоль на русском, пункты те же по смыслу):

1. [console.cloud.google.com](https://console.cloud.google.com) → меню → «IAM & Admin» → «Create a Project» → «Project Name»: ODIS → «Create».
2. Меню → «APIs & Services» → «Library» → «Google Calendar API» → «Enable».
3. Меню → «Google Auth platform» → «Branding» → «Get Started»: «App name» ODIS, «User support email» → «Next»; «Audience»: «External» → «Next»; «Contact Information» → «Next»; отметить «I agree to the Google API Services: User Data Policy» → «Continue» → «Create».
4. «Google Auth platform» → «Audience» → «Test users» → «Add users» → своя почта → «Save». Приложение остаётся в режиме тестирования.
5. «Google Auth platform» → «Clients» → «Create Client» → «Application type»: «Web application» → «Authorized JavaScript origins» → «Add URI»: адрес сайта, например `https://gavrishinigor.github.io` → «Create».
6. Client ID (`…apps.googleusercontent.com`) вставить в ODIS: Настройки → Google Календарь → «Сохранить» → «Подключить Календарь».

Client ID в код не вписывается: он хранится в настройках на телефоне. Вход живёт около часа, потом изменения ждут кнопки «Войти».
