# Chess: oturum başlangıç notu

Bu not, kullanıcı asistana yalnızca **Chess** yazdığında (veya `/chess` komutunu kullandığında) izlenecek akıştır. Asistanın yerel dosyalara erişimi olmalı. Erişim yoksa bunu ilk cümlede söyle ve kullanıcıdan proje klasörüne izin vermesini iste.

Taşınabilir yedek mesaj, hook veya komut desteği olmayan ortamlarda:

> Chess. Kişisel satranç projemin yerel başlangıç notunu (docs/chess-baslangic.md) aç ve kaldığımız yerden devam et.

## 0. Durumu belirle

1. `python scripts/coach-file.py where` ile koçluk dosyasının yolunu bul.
2. Yol yoksa **kurulum oturumu**, dosya var ama `profile.budget` boşsa **profil oturumu**, ikisi de doluysa **devam oturumu** uygula.
3. Kullanıcının izin verdiği klasörler dışında dosya okuma veya yazma. Vault veya hafıza kullanmadan önce izin iste ve izin verilen dosyaları `profile.storage` alanına yaz.

## 1. Kurulum oturumu

1. Chess.com kullanıcı adını sor.
2. Kişisel plan, çalışma geçmişi ve raporların hangi **yerel klasöre veya vault içindeki proje alanına** kaydedileceğini sor. Önerilen varsayılan: repo dışında `~/Satranc/coach.json`. Obsidian kullanıyorsa örnek: `<vault>/01-Projeler/Satranc/coach.json`.
3. `python scripts/coach-file.py init --path SEÇİLEN_YOL --username KULLANICI_ADI` çalıştır.
4. Raporu üret veya yenile ([otomasyon](otomasyon.md)) ve `python scripts/coach-file.py sync` ile arayüze kopyala.
5. Oturumu şu bilgiyle kapat: “Bir sonraki seansa aynı asistanda **Chess** yazarak başlayabilirsin. İlerlemen ve planın `SEÇİLEN_YOL` dosyasından okunacak. Gelecek seansta seni tanımak için birkaç soru soracağım.”

## 2. Profil oturumu

Daha önce paylaşılmış ve kullanılmasına izin verilmiş bilgi varsa yalnızca eksikleri sor. Soruları dört grupta, birer mesajla sor.

1. **Oyun geçmişi.** Satranca ne zaman başladın? Chess.com’dan önce nerede ve ne sıklıkla oynadın? Paylaşmak istersen kulüp, lisans veya turnuva deneyimin oldu mu?
2. **Seviye ve tempo.** Hangi tempoda gelişmek istiyorsun? O tempoda hedef Elo’n veya aralığın ne? Mevcut puanı herkese açık API’den al: `https://api.chess.com/pub/player/KULLANICI_ADI/stats` (`chess_rapid.last.rating` ve `last.date`). Değeri tempo ve tarihle `profile.ratings` dizisine yaz. Veri yoksa kullanıcıya sor.
3. **Çalışma geçmişi ve kaynaklar.** Daha önce ders, video, kitap, bulmaca veya düzenli analiz kullandın mı? Elinde fiziksel tahta, taş takımı, kitap, defter, kurs gibi neler var? Hangilerini plana katmak istiyorsun?
4. **Amaç ve gerçek zaman.** Keyif, arkadaşlarla oynamak, kulüp veya turnuva hazırlığı, daha ciddi bir hedef: önceliğin ne? Haftada gerçekte kaç gün ve kaç dakika ayırabilirsin? Zaman günlere nasıl dağılıyor, yakında değişecek mi?

“Eğlence için günde 30–60 dakika, ciddi turnuva hazırlığı için 3–4 saat” gibi rakamlar yalnızca konuşma örneğidir. Kullanıcının gerçek zamanını ve bu yükü sürdürebileceğini teyit et.

Sonra `coach.json` içinde şunları doldur ([alanlar](kocluk-dosyasi.md)):

- `profile` (geçmiş, hedef, tempo, puan, bütçe, kaynaklar).
- `periods`: kısa vade için örnek olarak yaklaşık iki ay (uzunluğu zamana ve başlangıç ölçümüne göre seç). İlk dönem temel taktik ve rapordaki kişisel hata temaları. Her dönem için ölçülebilir `exitCriteria` yaz: hedef tempoda son maç grubundaki hata oranı, tema bulmacalarında doğru oranı, planlanan çalışmayı sürdürme gibi. Orta vadede profesyonel maçlardan hamle tahmini, plan seçimi ve kritik an karşılaştırması. Uzun vadede yük kademeli olarak azalabilir.
- `week`: onaylanan bütçeye sığan günler. Her günün amacı, süresi, kaynağı ve kontrol edilebilir görevleri olsun. Fiziksel tahta varsa kritik pozisyonu kurup oynamak, kitap varsa belirli bölüm ve alıştırma, video varsa belirli bölüm ve tahtada tekrar. Uygunsa gündüz tahta veya kitap, akşam bir 5+0 maç ve kısa inceleme.
- `estimate`: hedef süresini güncel puan, hedef farkı, geçmiş çalışma ve doğrulanmış zamana göre **koşullu bir aralık** olarak yaz. Kısa örneklem belirsizliğini belirt. İlk ölçümden sonra yeniden değerlendir.
- `log`: tarih, `type: "plan"`, metin ve gerekçe. `nextStep`: sonraki oturumun ilk işi.

`validate` ve `sync` çalıştır. Kullanıcıya planı, gerekçesini ve haftalık toplamı göster.

## 3. Devam oturumu

1. `coach.json` dosyasını oku. Kullanıcıya son `log` kayıtlarını, mevcut dönemi ve `nextStep` alanını kısaca özetle.
2. İndirilmiş bir ilerleme dosyası varsa (`satranc-ilerleme-*.json`) `merge-progress` ile ekle.
3. Yeni maçlar için raporu yenile. Tekrarlanan hataları temalarla karşılaştır, `themes` ve `profile.ratings` alanlarını güncelle.
4. Hafta bittiyse yeni `week` hazırla. Tamamlananları ve önceki planın özetini `log` içinde koru. Süre, hedef veya kaynak değiştiyse yeni düzeni gerekçesiyle göster.
5. Dönem ölçütü sağlandıysa sonraki döneme geç ve tarihleri gerekçesiyle güncelle.
6. Bitirirken `validate` ve `sync` çalıştır, `nextStep` yaz.

## Gizlilik

Kullanıcı profili, raporlar, maç arşivi, notlar ve kayıtlar yerel çalışma alanında kalır. Repoya yalnızca kod, boş şablonlar ve kurmaca örnekler girer.
