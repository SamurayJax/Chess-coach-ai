# Maç raporunu yenile

Rapor yenileyici, Chess.com’dan tamamlanmış puanlı rapid maçlarını alır, yerel Stockfish ile analiz eder ve sonucu arayüzün okuyabileceği bir JSON dosyasına yazar. Veriler yerelde kalır. Git’e yalnızca kaynak kodu ve kurmaca örnekleri ekle.

## Bir kez çalıştır

Python 3.11+, Git ve Stockfish kuruluysa proje kökünde bir sanal ortam oluşturup analiz paketini kur. Aşağıdaki komutlar Linux ve macOS içindir. Windows’ta sanal ortamın Python yolu `.venv\Scripts\python.exe` olur.

```sh
python -m venv .venv
.venv/bin/python -m pip install 'git+https://github.com/m-allakov/chess-coach.git@8331d85b5ec4f655ea78e6d650b7471251253db1' tzdata
.venv/bin/python scripts/refresh-report.py --username KULLANICI_ADI --stockfish /TAM/YOL/stockfish
```

`KULLANICI_ADI` ve motor yolunu değiştir. Stockfish zaten `PATH` üzerindeyse `--stockfish` seçeneğini atlayabilirsin. Başka bir bölge için `--timezone Europe/Berlin` gibi geçerli bir saat dilimi belirtebilirsin. Rapor varsayılan olarak `dist/data.json` dosyasına, analiz önbelleği `.chess-coach/<kullanıcı>.sqlite3` dosyasına yazılır. [Yerel arayüzü aç](../README.md#yerelde-çalıştır) veya açıksa sayfayı yeniden yükle.

## Sohbetten iste

Yerel dosyalara ve komut satırına erişebilen asistanına şu mesajı verebilirsin.

> Baksana, Chess.com kullanıcı adım KULLANICI_ADI. Bu repodaki rapor yenileyiciyi çalıştır, son tamamlanmış rapid maçlarımı kontrol et. Önceki rapor varsa karşılaştırıp tekrar eden hatalarımı ve bu hafta neye çalışmam gerektiğini Türkçe özetle. Raporu yerel çalışma alanımda tut.

## Genel bakışta koç yorumu

Genel bakış, yeterli hamle olduğunda son 15 maç ile önceki 15 maçın hata oranlarını oyun evresine göre de karşılaştırır. Aynı kullanıcıya ait mevcut çalışma planı ve [koçluk kaydından](kayit-formati.md) gelen koç notu yenilemede korunur. Bir yapay zekâ komutu seçmek istersen yenileme komutunun en sonuna `--coach-command /TAM/YOL/yorum-komutu` ekle. Komut, standart girdiden `instruction` ve `aggregates` içeren UTF-8 JSON okur ve standart çıktıya kısa bir Türkçe yorum yazar. Yapay zekâya yalnızca toplu istatistikler verilir. Kimlik doğrulamayı seçtiğin araç kendi yapılandırmasından yönetir. Aynı maç grubuna yeniden yorum yazdırmak için `--coach-command` seçeneğinden önce `--force-coach` ekle.

## Sekiz saatte bir yenile

Elle yenilemenin çalıştığını gördükten sonra bu komutu yerel zamanlayıcıya ekleyebilirsin. Linux ve macOS için örnek `crontab -e` satırı aşağıda. Bilgisayarın yerel saatine göre 00.00, 08.00 ve 16.00’da çalışır.

```cron
0 */8 * * * cd "/TAM/YOL/Chess-coach-ai" && .venv/bin/python scripts/refresh-report.py --username KULLANICI_ADI --stockfish "/TAM/YOL/stockfish"
```

Windows Görev Zamanlayıcı’da sanal ortamın Python yürütücüsünü program olarak seç, komut satırı bağımsız değişkenlerini ekle ve çalışma dizini olarak repo kökünü ver. Tetikleyiciyi günlük başlatıp sekiz saatte bir tekrar edecek şekilde ayarla.

Görevin çalışması için bilgisayarın açık ve çevrimiçi olması gerekir. Yeni rapor yerel arayüzün **Yerel raporu yenile** düğmesiyle görünür. Özel barındırılan arayüz, son yayımlanan raporu gösterir.
