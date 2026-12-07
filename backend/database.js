const sqlite3 = require('sqlite3');
const { open } = require('sqlite');
const path = require('path');

let dbPromise = null;

async function initDatabaseInstance() {
  const dbDir = process.env.DATABASE_DIR || __dirname;
  const dbPath = path.join(dbDir, 'database.sqlite');
  const instance = await open({
    filename: dbPath,
    driver: sqlite3.Database
  });

  // Enable WAL mode, busy timeout, and foreign key support
  await instance.run('PRAGMA journal_mode = WAL');
  await instance.run('PRAGMA busy_timeout = 5000');
  await instance.run('PRAGMA foreign_keys = ON');

  // Create tables
  await instance.exec(`
    CREATE TABLE IF NOT EXISTS users (
      email TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      security_question TEXT,
      security_answer_hash TEXT,
      last_login_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS quizzes (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      user_email TEXT NOT NULL,
      categories TEXT NOT NULL,
      icon TEXT DEFAULT '📝',
      game_mode TEXT NOT NULL DEFAULT 'jeopardy',
      is_complete INTEGER DEFAULT 0,
      is_public INTEGER DEFAULT 0,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_email) REFERENCES users(email) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS user_favorites (
      user_email TEXT NOT NULL,
      quiz_id TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_email, quiz_id),
      FOREIGN KEY (user_email) REFERENCES users(email) ON DELETE CASCADE,
      FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS lobby_creations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room_code TEXT NOT NULL,
      game_mode TEXT NOT NULL DEFAULT 'jeopardy',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS request_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      path TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // Migrations for existing databases
  const migrations = [
    'ALTER TABLE users ADD COLUMN security_question TEXT',
    'ALTER TABLE users ADD COLUMN security_answer_hash TEXT',
    'ALTER TABLE quizzes ADD COLUMN is_complete INTEGER DEFAULT 0',
    'ALTER TABLE users ADD COLUMN last_login_at DATETIME',
    'ALTER TABLE quizzes ADD COLUMN updated_at DATETIME',
    'ALTER TABLE quizzes ADD COLUMN is_public INTEGER DEFAULT 0',
    "ALTER TABLE quizzes ADD COLUMN icon TEXT DEFAULT '📝'",
    "ALTER TABLE quizzes ADD COLUMN game_mode TEXT NOT NULL DEFAULT 'jeopardy'",
    "ALTER TABLE lobby_creations ADD COLUMN game_mode TEXT NOT NULL DEFAULT 'jeopardy'"
  ];

  for (const sql of migrations) {
    try {
      await instance.run(sql);
    } catch (e) {
      // Ignore duplicate column error on already-migrated databases
      if (!String(e.message || '').includes('duplicate column')) {
        console.warn('Migration warning:', e.message);
      }
    }
  }

  // Create indexes for fast queries & admin dashboards
  await instance.exec(`
    CREATE INDEX IF NOT EXISTS idx_quizzes_user_email ON quizzes(user_email);
    CREATE INDEX IF NOT EXISTS idx_quizzes_community ON quizzes(is_public, is_complete, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_quizzes_game_mode ON quizzes(game_mode);
    CREATE INDEX IF NOT EXISTS idx_request_logs_created_at ON request_logs(created_at);
    CREATE INDEX IF NOT EXISTS idx_lobby_creations_created_at ON lobby_creations(created_at);
    CREATE INDEX IF NOT EXISTS idx_users_created_at ON users(created_at);
  `);

  // Seed default AI quizzes for community pool
  try {
    await seedDefaultQuizzes(instance);
    console.log('Default AI quizzes successfully verified/seeded.');
  } catch (err) {
    console.error('Error seeding default AI quizzes:', err);
  }

  return instance;
}

async function getDatabase() {
  if (!dbPromise) {
    dbPromise = initDatabaseInstance().catch((err) => {
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}

async function seedDefaultQuizzes(db) {
  const aiEmail = 'ai-assistant@jeopardy.app';
  
  // Ensure AI User exists (system account — cannot be logged into or reset)
  await db.run(`
    INSERT INTO users (email, username, password_hash, security_question, security_answer_hash)
    VALUES (?, ?, ?, NULL, NULL)
    ON CONFLICT(email) DO UPDATE SET username=excluded.username, security_question=NULL, security_answer_hash=NULL
  `, [
    aiEmail,
    'AI-Quizzer 🤖',
    '!LOCKED_SYSTEM_ACCOUNT!'
  ]);

  const quizzes = [
    {
      id: 'ai-quiz-mcu',
      name: 'Marvel Cinematic Universe 🦸‍♂️',
      icon: '🛡️',
      categories: [
        {
          name: 'Superhelden 🦸‍♂️',
          questions: [
            { text: 'Wie lautet der bürgerliche Name des genialen Erfinders und Milliardärs Iron Man?', answer: 'Tony Stark', value: 100 },
            { text: 'Welcher mächtige Gott des Donners trägt den magischen Hammer Mjölnir?', answer: 'Thor (Odinson)', value: 200 },
            { text: 'Welcher Teenager erhält durch den Biss einer radioaktiven Spinne Superkräfte?', answer: 'Peter Parker (Spider-Man)', value: 300 },
            { text: 'Wie heißt die hochintelligente Cousine von Bruce Banner, die ebenfalls Hulk-Kräfte besitzt?', answer: 'Jennifer Walters (She-Hulk)', value: 400 },
            { text: 'Wie lautet der echte Name des Königs von Wakanda und ersten Black Panther im MCU?', answer: 'T\'Challa', value: 500 }
          ]
        },
        {
          name: 'Infinity-Steine 💎',
          questions: [
            { text: 'Welcher violette Titan will alle sechs Steine sammeln, um die Hälfte des Lebens auszulöschen?', answer: 'Thanos', value: 100 },
            { text: 'Welcher Stein befindet sich zunächst in Lokis Zepter und später in Visions Stirn?', answer: 'Gedankenstein (Mind Stone)', value: 200 },
            { text: 'In welchem blauen, würfelförmigen Artefakt ist der Raumstein versteckt?', answer: 'Tesserakt (Tesseract)', value: 300 },
            { text: 'Auf welchem düsteren Planeten bewacht Red Skull den Seelenstein?', answer: 'Vormir', value: 400 },
            { text: 'Welcher Stein wird von Doctor Strange im Auge von Agamotto beschützt?', answer: 'Zeitstein (Time Stone)', value: 500 }
          ]
        },
        {
          name: 'Zitate & Momente 💬',
          questions: [
            { text: 'Welchen emotionalen Satz sagt Tony Stark zu seiner Tochter Morgan, den sie später erwidert?', answer: 'Ich liebe dich mal 3000 / Ich liebe dich 3000', value: 100 },
            { text: 'Welchen Kampfruf nutzt Captain America, um das gesamte Team zum Gefecht aufzurufen?', answer: 'Avengers sammeln! / Avengers Assemble!', value: 200 },
            { text: '„Ich bin ___“ ist der einzige Satz, den dieses baumartige Guardians-Mitglied sprechen kann.', answer: 'Groot', value: 300 },
            { text: 'Welcher Held opfert sich am Ende von Avengers: Endgame, um Thanos\' Armee wegzuschnippen?', answer: 'Iron Man / Tony Stark', value: 400 },
            { text: 'Welcher Heimatplanet von Thor wird im Film „Tag der Entscheidung“ durch Surtur vernichtet?', answer: 'Asgard', value: 500 }
          ]
        },
        {
          name: 'Schurken & Feinde 😈',
          questions: [
            { text: 'Thors Adoptivbruder und Gott des Schabernacks führt die Chitauri-Invasion in New York an.', answer: 'Loki', value: 100 },
            { text: 'Welche mörderische künstliche Intelligenz will die Menschheit durch einen Meteoriteneinschlag ausrotten?', answer: 'Ultron', value: 200 },
            { text: 'Welcher Spezialeffekt-Künstler und Trickbetrüger kämpft in London gegen Spider-Man?', answer: 'Mysterio (Quentin Beck)', value: 300 },
            { text: 'Wie heißt die skrupellose Göttin des Todes und ältere Schwester von Thor?', answer: 'Hela', value: 400 },
            { text: 'Wie heißt der unsterbliche Vater von Shang-Chi, der die legendären Zehn Ringe besitzt?', answer: 'Wenwu (Der Mandarin)', value: 500 }
          ]
        },
        {
          name: 'Technik & Orte 🚀',
          questions: [
            { text: 'Aus welchem technologisch hochentwickelten afrikanischen Land stammt das Metall Vibranium?', answer: 'Wakanda', value: 100 },
            { text: 'Wie heißt das imposante S.H.I.E.L.D.-Hauptquartier in Washington D.C., das von Hydra unterwandert wurde?', answer: 'Triskelion', value: 200 },
            { text: 'In welchem winzigen Reich herrschen eigene Gesetze der Zeit, was Zeitreisen ermöglicht?', answer: 'Quantenreich (Quantum Realm)', value: 300 },
            { text: 'Welches Sprachassistenten-System steuerte Starks Rüstungen, bevor es in Vision hochgeladen wurde?', answer: 'J.A.R.V.I.S.', value: 400 },
            { text: 'In welchem Küstenort in Norwegen gründen die asgardischen Flüchtlinge ihre neue Heimat?', answer: 'New Asgard (Tønsberg)', value: 500 }
          ]
        }
      ]
    },
    {
      id: 'ai-quiz-hdr',
      name: 'Der Herr der Ringe 💍',
      icon: '🧙‍♂️',
      categories: [
        {
          name: 'Gefährten & Helden 🧙‍♂️',
          questions: [
            { text: 'Dieser alte Zauberer führt die Gefährten an, bevor er in den Minen von Moria stürzt.', answer: 'Gandalf (der Graue)', value: 100 },
            { text: 'Dieser mutige Waldläufer aus dem Norden wird am Ende zum König von Gondor gekrönt.', answer: 'Aragorn (Elessar)', value: 200 },
            { text: 'Dieser treue Zwerg streitet sich ständig scherzhaft mit dem Elben Legolas.', answer: 'Gimli', value: 300 },
            { text: 'Dieser tragische Sohn des Truchsesses von Gondor stirbt beim Schutz der Hobbits Merry und Pippin.', answer: 'Boromir', value: 400 },
            { text: 'So lautet der wahre Geburtsname des geschöpfes Gollum, bevor er den Ring fand.', answer: 'Smeagol', value: 500 }
          ]
        },
        {
          name: 'Geografie 🗺️',
          questions: [
            { text: 'In diesem idyllischen und friedlichen Land leben die Hobbits wie Frodo und Bilbo.', answer: 'Das Auenland', value: 100 },
            { text: 'In dieses düstere Land im Osten muss der Eine Ring gebracht werden, um ihn zu vernichten.', answer: 'Mordor', value: 200 },
            { text: 'So heißt die Zuflucht der Elben, die von Lord Elrond beherrscht wird.', answer: 'Bruchtal (Rivendell)', value: 300 },
            { text: 'Dieses goldene Waldkönigreich wird von Galadriel und Celeborn regiert.', answer: 'Lothlorien', value: 400 },
            { text: 'Dieses riesige, uralte Zwergenkönigreich in den Nebelbergen liegt in Trümmern und Dunkelheit.', answer: 'Moria (Khazad-dum)', value: 500 }
          ]
        },
        {
          name: 'Artefakte & Waffen 💍',
          questions: [
            { text: 'So viele Ringe erhielten die sterblichen Menschen, die später zu Nazgul wurden.', answer: 'Neun (9)', value: 100 },
            { text: 'Dieses elbische Schwert leuchtet blau, wenn Orks in der Nähe sind.', answer: 'Stich (Sting)', value: 200 },
            { text: 'Aus diesem extrem widerstandsfähigen und wertvollen Silbermetall besteht Frodos Kettenhemd.', answer: 'Mithril', value: 300 },
            { text: 'So heißen die sehenden Steine, mit denen Sauron und Saruman kommunizieren.', answer: 'Palantiri / Palantir', value: 400 },
            { text: 'Dieses legendäre Schwert von Elendil wurde in Bruchtal neu geschmiedet und heißt nun Anduril.', answer: 'Narsil', value: 500 }
          ]
        },
        {
          name: 'Kreaturen 🐉',
          questions: [
            { text: 'Diese riesigen, elefantenähnlichen Kriegskreaturen werden in der Schlacht eingesetzt.', answer: 'Mumakil (Olifanten)', value: 100 },
            { text: 'Dieses uralte Monster aus Feuer und Schatten haust tief in den Minen von Moria.', answer: 'Der Balrog', value: 200 },
            { text: 'Diese gigantische Spinne belauert den Pass von Cirith Ungol.', answer: 'Kankra (Shelob)', value: 300 },
            { text: 'Diese baumähnlichen Hirten des Waldes beschützen die Bäume und belagern Isengart.', answer: 'Ents', value: 400 },
            { text: 'Aus welchen gezüchteten Super-Orks besteht Sarumans verheerende Angriffsarmee?', answer: 'Uruk-hai', value: 500 }
          ]
        },
        {
          name: 'Zitate & Events 📜',
          questions: [
            { text: 'Welches Wort muss Gandalf sprechen, um das Westtor von Moria zu öffnen?', answer: 'Mellon (Freund)', value: 100 },
            { text: 'Was ruft Gandalf dem Balrog auf der Brücke von Khazad-dum laut entgegen?', answer: 'Du kannst nicht vorbei! / Ihr könnt nicht vorbei!', value: 200 },
            { text: 'In welcher Festung verschanzen sich die Rohirrim während der großen Schlacht im zweiten Teil?', answer: 'Helms Klamm', value: 300 },
            { text: 'Vor welcher großen, weißen Stadt Gondors findet die Schlacht auf den Pelennor-Feldern statt?', answer: 'Minas Tirith', value: 400 },
            { text: 'In welchem Zeitalter von Mittelerde spielt die Handlung des Herrn der Ringe?', answer: 'Drittes Zeitalter', value: 500 }
          ]
        }
      ]
    },
    {
      id: 'ai-quiz-sw',
      name: 'Star Wars Universum 🌌',
      icon: '🚀',
      categories: [
        {
          name: 'Jedi & Sith ⚔️',
          questions: [
            { text: 'Dieser grüne, winzige Großmeister leitet seit Jahrhunderten den Jedi-Orden.', answer: 'Yoda', value: 100 },
            { text: 'So lautet der Geburtsname des gefallenen Jedi-Ritters, der zu Darth Vader wurde.', answer: 'Anakin Skywalker', value: 200 },
            { text: 'Dieser rothäutige Sith-Schüler von Darth Sidious kämpft mit einer Doppelklinge.', answer: 'Darth Maul', value: 300 },
            { text: 'Welcher legendäre Jedi-Meister war der Mentor von Anakin und Luke Skywalker?', answer: 'Obi-Wan Kenobi', value: 400 },
            { text: 'Diese Jedi-Regel besagt, dass es immer nur zwei aktive Sith geben darf (Meister und Schüler).', answer: 'Regel der Zwei (Rule of Two)', value: 500 }
          ]
        },
        {
          name: 'Planeten 🌌',
          questions: [
            { text: 'Dieser Wüstenplanet ist die Heimat von Anakin und Luke Skywalker.', answer: 'Tatooine', value: 100 },
            { text: 'Dieser frostige Eisplanet beherbergt die Echo-Basis der Rebellen in Episode V.', answer: 'Hoth', value: 200 },
            { text: 'Dieser gigantische Stadt-Planet dient als politisches Zentrum der Galaxis.', answer: 'Coruscant', value: 300 },
            { text: 'Auf diesem bewaldeten Mond leben die pelzigen Ewoks, die den Rebellen helfen.', answer: 'Endor', value: 400 },
            { text: 'Dieser friedliche Planet, Heimat von Prinzessin Leia, wird vom Todesstern vernichtet.', answer: 'Alderaan', value: 500 }
          ]
        },
        {
          name: 'Raumschiffe & Technik 🚀',
          questions: [
            { text: 'Dieses legendäre, modifizierte Frachtschiff wird von Han Solo und Chewbacca geflogen.', answer: 'Millennium Falke (Millennium Falcon)', value: 100 },
            { text: 'So heißen die wendigen, kreuzförmigen Sternenjäger der Rebellen-Allianz.', answer: 'X-Wing', value: 200 },
            { text: 'Diese mondgroße Kampfstation des Imperiums kann ganze Planeten sprengen.', answer: 'Todesstern (Death Star)', value: 300 },
            { text: 'Dieses imperiale Schiff dient als riesiges, keilförmiges Schlachtschiff der Flotte.', answer: 'Sternenzerstörer (Star Destroyer)', value: 400 },
            { text: 'Dieser berühmte Kessel-Flugrekord von Han Solo wird in Parsecs gemessen.', answer: 'Kessel-Run in weniger als 12 Parsecs', value: 500 }
          ]
        },
        {
          name: 'Droiden & Aliens 🤖',
          questions: [
            { text: 'Dieser zylinderförmige, blau-weiße Astromech-Droide ist ein treuer Begleiter.', answer: 'R2-D2', value: 100 },
            { text: 'Dieser goldene, protokollarische Droide spricht über 6 Millionen Kommunikationsformen.', answer: 'C-3PO', value: 200 },
            { text: 'Zu welcher pelzigen Alien-Spezies gehört Chewbacca?', answer: 'Wookiee', value: 300 },
            { text: 'Dieses kleine, grüne Kind derselben Spezies wie Yoda wird liebevoll Baby Yoda genannt.', answer: 'Grogu', value: 400 },
            { text: 'Welche rücksichtslosen, echsenartigen Kopfgeldjäger jagen für das Imperium (wie Bossk)?', answer: 'Trandoshaner', value: 500 }
          ]
        },
        {
          name: 'Zitate & Lore 📜',
          questions: [
            { text: 'Welchen berühmten Wunsch geben sich die Jedi gegenseitig mit auf den Weg?', answer: 'Möge die Macht mit dir sein!', value: 100 },
            { text: 'In welcher berüchtigten Kantina auf Tatooine treffen Luke und Obi-Wan auf Han Solo?', answer: 'Mos Eisley Cantina', value: 200 },
            { text: 'Welches schockierende Geheimnis offenbart Darth Vader Luke Skywalker in Episode V?', answer: 'Dass er sein Vater ist ("Ich bin dein Vater")', value: 300 },
            { text: 'Wer schoss in der originalen Kinofassung zuerst: Han Solo oder Greedo?', answer: 'Han Solo (Han shot first)', value: 400 },
            { text: 'Wie heißen die mikroskopischen Organismen im Blut, die die Macht-Sensitivität bestimmen?', answer: 'Midi-Chlorianer', value: 500 }
          ]
        }
      ]
    },
    {
      id: 'ai-quiz-gaming',
      name: 'Reines Gaming Quiz 🕹️',
      icon: '🎮',
      categories: [
        {
          name: 'Klassiker 🕹️',
          questions: [
            { text: 'In diesem Spiel stapelt man fallende Blöcke zu perfekten Linien.', answer: 'Tetris', value: 100 },
            { text: 'Dieses gelbe, kreisförmige Wesen frisst Punkte in einem Labyrinth und flieht vor Geistern.', answer: 'Pac-Man', value: 200 },
            { text: 'Dieses Spiel von 1993 gilt als Urvater der modernen Ego-Shooter.', answer: 'Doom', value: 300 },
            { text: 'In dieser Lebenssimulation baut man Häuser, steuert virtuelle Menschen und löscht manchmal die Pool-Leiter.', answer: 'Die Sims', value: 400 },
            { text: 'Diese bahnbrechende 3D-Konsole von Nintendo erschien 1996 in Europa.', answer: 'Nintendo 64 (N64)', value: 500 }
          ]
        },
        {
          name: 'Welten & Universen 🌎',
          questions: [
            { text: 'Diese dystopische Megacity ist der Hauptschauplatz von Cyberpunk 2077.', answer: 'Night City', value: 100 },
            { text: 'In diesem postapokalyptischen Ödland sucht man in Tresoren namens Vaults Schutz.', answer: 'Fallout', value: 200 },
            { text: 'Dieses Fantasy-Königreich ist der Schauplatz fast aller Hauptspiele der Zelda-Reihe.', answer: 'Hyrule', value: 300 },
            { text: 'In welchem MMORPG bereist man die riesige Fantasy-Welt von Azeroth?', answer: 'World of Warcraft (WoW)', value: 400 },
            { text: 'Diese geheimnisvollen, ringförmigen Welten namens Halos werden in einer Shooter-Reihe erforscht.', answer: 'Halo', value: 500 }
          ]
        },
        {
          name: 'Helden & Schurken 🦸',
          questions: [
            { text: 'Dieser rote Mützen tragende Klempner ist das weltberühmte Maskottchen von Nintendo.', answer: 'Mario', value: 100 },
            { text: 'Diese Archäologin und Grabräuberin ist die Heldin der Tomb Raider-Reihe.', answer: 'Lara Croft', value: 200 },
            { text: 'Er ist der grüngewandete Held, der Prinzessin Zelda retten muss.', answer: 'Link', value: 300 },
            { text: 'Dieser grimmige Hexer mit weißen Haaren jagt Monster in "The Witcher".', answer: 'Geralt von Riva', value: 400 },
            { text: 'Dieser wütende Kriegsgott kämpft mit Chaosklingen gegen den Olymp und Asgard.', answer: 'Kratos', value: 500 }
          ]
        },
        {
          name: 'Entwickler 🏢',
          questions: [
            { text: 'Dieses legendäre Studio erschuf die Blockbuster-Reihen GTA und Red Dead Redemption.', answer: 'Rockstar Games', value: 100 },
            { text: 'Dieses PC-Vertriebsplattform-Betreiber schuf Half-Life und Steam.', answer: 'Valve', value: 200 },
            { text: 'Dieses französische Studio ist bekannt für Assassin’s Creed und Far Cry.', answer: 'Ubisoft', value: 300 },
            { text: 'Aus welchem polnischen Studio stammt das Rollenspiel The Witcher 3?', answer: 'CD Projekt Red', value: 400 },
            { text: 'Dieser japanische Kult-Entwickler erschuf Dark Souls und Elden Ring.', answer: 'FromSoftware', value: 500 }
          ]
        },
        {
          name: 'Zitate & Trivia 💬',
          questions: [
            { text: 'Welcher Satz aus Skyrim über ein bestimmtes Körperteil wurde zum weltweiten Meme?', answer: 'Abenteurer, bis ich einen Pfeil ins Knie bekam', value: 100 },
            { text: 'Aus welchem Spiel stammt das Zitat „Die Torte ist eine Lüge“ (The cake is a lie)?', answer: 'Portal', value: 200 },
            { text: 'Wie heißt die wertvolle Währung in den Animal Crossing-Spielen?', answer: 'Sternis', value: 300 },
            { text: 'Welcher berühmte Counter-Strike-Modus befasst sich mit Geiselbefreiungen (Präfix)?', answer: 'cs_ (z.B. cs_office)', value: 400 },
            { text: 'In welchem Jahr erschien die allererste Sony PlayStation in Japan?', answer: '1994', value: 500 }
          ]
        }
      ]
    },
    {
      id: 'ai-quiz-movies',
      name: 'Reines Film Quiz 🎬',
      icon: '🎥',
      categories: [
        {
          name: 'Klassiker 🎞️',
          questions: [
            { text: 'In dieser dreiteiligen Reihe reist Marty McFly mit einem DeLorean durch die Zeit.', answer: 'Zurück in die Zukunft', value: 100 },
            { text: 'Dieser Pate-Schauspieler prägte als Don Vito Corleone die Kinogeschichte.', answer: 'Marlon Brando', value: 200 },
            { text: 'In welchem Thriller von 1999 darf man nicht über den „Club“ sprechen?', answer: 'Fight Club', value: 300 },
            { text: 'Welcher berühmte Gefängnis-Film mit Tim Robbins gilt auf IMDb als der bestbewertete Film aller Zeiten?', answer: 'Die Verurteilten (The Shawshank Redemption)', value: 400 },
            { text: 'In diesem legendären Film von Orson Welles dreht sich alles um das letzte Wort „Rosebud“.', answer: 'Citizen Kane', value: 500 }
          ]
        },
        {
          name: 'Regisseure 🎬',
          questions: [
            { text: 'Dieser Regisseur drehte Titanic, Aliens und die Avatar-Filme.', answer: 'James Cameron', value: 100 },
            { text: 'Er inszenierte düstere Meisterwerke wie Inception, Interstellar und The Dark Knight.', answer: 'Christopher Nolan', value: 200 },
            { text: 'Dieser Kult-Regisseur drehte Pulp Fiction, Kill Bill und Ingourious Basterds.', answer: 'Quentin Tarantino', value: 300 },
            { text: 'Dieser Regisseur gilt als „Master of Suspense“ und schuf den Klassiker Psycho.', answer: 'Alfred Hitchcock', value: 400 },
            { text: 'Welcher Regisseur schuf Blockbuster wie Jurassic Park, E.T. und Schindlers Liste?', answer: 'Steven Spielberg', value: 500 }
          ]
        },
        {
          name: 'Berühmte Zitate 🗣️',
          questions: [
            { text: 'Aus welchem Boxer-Film stammt der emotionale Schrei „Adrian!“?', answer: 'Rocky', value: 100 },
            { text: '„Ich seh dir in die Augen, Kleines“ ist ein weltberühmtes Zitat aus welchem Filmklassiker?', answer: 'Casablanca', value: 200 },
            { text: '„Ich werde ihm ein Angebot machen, das er nicht ablehnen kann“ stammt aus welchem Meisterwerk?', answer: 'Der Pate (The Godfather)', value: 300 },
            { text: 'Aus welchem Horror-Klassiker stammt das Zitat „Hier ist Jack!“ (Here’s Johnny!)?', answer: 'The Shining', value: 400 },
            { text: '„Das Leben ist wie eine Schachtel Pralinen“ ist das Lebensmotto von welchem Filmhelden?', answer: 'Forrest Gump', value: 500 }
          ]
        },
        {
          name: 'Soundtracks 🎵',
          questions: [
            { text: 'Dieser Komponist schuf die Soundtracks für Star Wars, Harry Potter und Indiana Jones.', answer: 'John Williams', value: 100 },
            { text: 'Dieser deutsche Starkomponist untermalte Fluch der Karibik, Gladiator und Inception.', answer: 'Hans Zimmer', value: 200 },
            { text: 'Die epische Musik zur „Der Herr der Ringe“-Trilogie stammt aus der Feder welches Komponisten?', answer: 'Howard Shore', value: 300 },
            { text: 'In welchem Tanz- und Musikfilm singt Gene Kelly im Regen?', answer: 'Singin’ in the Rain', value: 400 },
            { text: 'Dieser italienische Komponist schuf das weltberühmte Mundharmonika-Thema aus „Spiel mir das Lied vom Tod“.', answer: 'Ennio Morricone', value: 500 }
          ]
        },
        {
          name: 'Blockbuster 🍿',
          questions: [
            { text: 'Welches Filmuniversum enthält Iron Man, Captain America und die Avengers?', answer: 'Marvel Cinematic Universe (MCU)', value: 100 },
            { text: 'Welcher Film von 2009 hielt jahrelang den Rekord als finanziell erfolgreichster Film weltweit?', answer: 'Avatar', value: 200 },
            { text: 'Dieses Agenten-Franchise dreht sich um den Geheimagenten 007 des MI6.', answer: 'James Bond', value: 300 },
            { text: 'In dieser Action-Reihe vollführt Keanu Reeves spektakuläre Schießereien wegen seines Hundes.', answer: 'John Wick', value: 400 },
            { text: 'Welcher Film über ein historisches britisches Luxusschiff gewann im Jahr 1998 sagenhafte 11 Oscars?', answer: 'Titanic', value: 500 }
          ]
        }
      ]
    },
    {
      id: 'ai-quiz-cars',
      name: 'Autos & Motoren 🚗',
      icon: '🚗',
      categories: [
        {
          name: 'Automarken & Logos 🏷️',
          questions: [
            { text: 'Welcher deutsche Autohersteller hat vier ineinandergreifende Ringe als Logo?', answer: 'Audi', value: 100 },
            { text: 'Welcher weltberühmte italienische Sportwagenhersteller hat ein aufbäumendes schwarzes Pferd als Wappen?', answer: 'Ferrari', value: 200 },
            { text: 'Zu welchem großen deutschen Automobilkonzern gehören die britischen Luxusmarken Bentley und Bugatti?', answer: 'Volkswagen / VW (Konzern)', value: 300 },
            { text: 'Welche schwedische Premiummarke trennte sich von Volvo und stellt ausschließlich Hochleistungs-Elektroautos her?', answer: 'Polestar', value: 400 },
            { text: 'Aus welchem Land stammt der Automobilhersteller Subaru, dessen Name das Sternbild der Plejaden bezeichnet?', answer: 'Japan', value: 500 }
          ]
        },
        {
          name: 'Supersportwagen ⚡',
          questions: [
            { text: 'Welcher Elektroauto-Hersteller brachte den extrem beschleunigungsstarken „Model S Plaid“ auf den Markt?', answer: 'Tesla', value: 100 },
            { text: 'Welcher französisch-deutsche Supersportwagen knackte als Chiron als einer der ersten die 490 km/h-Marke?', answer: 'Bugatti (Chiron)', value: 200 },
            { text: 'Welcher legendäre britische Supersportwagen der 90er besaß drei Sitze (Fahrer mittig) und einen BMW-V12?', answer: 'McLaren F1', value: 300 },
            { text: 'Welcher US-amerikanische Tuner und Supersportwagenhersteller baute die Modelle Venom GT und F5?', answer: 'Hennessey (Special Performance)', value: 400 },
            { text: 'Welcher schwedische Hersteller ist bekannt für innovative Rekord-Megacars wie den Jesko und Regera?', answer: 'Koenigsegg', value: 500 }
          ]
        },
        {
          name: 'Technik & Motoren ⚙️',
          questions: [
            { text: 'Für welche Motorbauart steht die Abkürzung „TDI“ bei vielen Dieselfahrzeugen?', answer: 'Turbocharged Direct Injection (Turbo-Dieseldirekteinspritzer)', value: 100 },
            { text: 'Welche besondere Motorbauart, bei der sich Kolben horizontal gegenüberliegen, nutzt Porsche traditionell im 911er?', answer: 'Boxermotor', value: 200 },
            { text: 'Wie nennt man das Bauteil, das die Abgase nutzt, um frische Luft mit hohem Druck in den Brennraum zu pressen?', answer: 'Turbolader (Abgasturbolader)', value: 300 },
            { text: 'Welcher rotierende Kolbenmotor, benannt nach seinem deutschen Erfinder, trieb legendäre Mazda-Sportwagen wie den RX-7 an?', answer: 'Wankelmotor', value: 400 },
            { text: 'Wie nennt man das Differenzialgetriebe, das bei Kurvenfahrten die Drehzahlen der angetriebenen Räder ausgleicht?', answer: 'Ausgleichsgetriebe / Differenzial', value: 500 }
          ]
        },
        {
          name: 'Film- & Kultautos 🎬',
          questions: [
            { text: 'Welches Auto dient in der Filmreihe „Zurück in die Zukunft“ als Zeitmaschine?', answer: 'DeLorean DMC-12', value: 100 },
            { text: 'Wie heißt der sprechende, schwarzglänzende Pontiac Firebird mit künstlicher Intelligenz aus der Serie Knight Rider?', answer: 'K.I.T.T.', value: 200 },
            { text: 'Welches britische Agentenauto (Modell DB5) ist untrennbar mit James Bond verbunden?', answer: 'Aston Martin DB5', value: 300 },
            { text: 'Unter welchem Kosenamen ist der legendäre VW Käfer aus der Disney-Filmreihe (Startnummer 53) bekannt?', answer: 'Herbie', value: 400 },
            { text: 'Welches modifizierte weiße Filmauto („Ecto-1“) fahren die Ghostbusters bei ihren Einsätzen?', answer: 'Cadillac Miller-Meteor (Kombiwagen)', value: 500 }
          ]
        },
        {
          name: 'Geschichte 📜',
          questions: [
            { text: 'Welcher US-Industrielle revolutionierte die Automobilproduktion durch die Einführung der Fließbandarbeit beim Model T?', answer: 'Henry Ford', value: 100 },
            { text: 'Welcher berühmte Kleinstwagen von Rover wurde in den 1960er Jahren zum Kultobjekt und britischen Wahrzeichen?', answer: 'Mini (Classic Mini)', value: 200 },
            { text: 'Welcher legendäre deutsche Sportwagen trägt seit 1963 die Typschlüsselnummer 911?', answer: 'Porsche 911', value: 300 },
            { text: 'Welcher Mercedes-Klassiker der 1950er Jahre ist weltberühmt für seine spektakulären Flügeltüren?', answer: 'Mercedes-Benz 300 SL (Flügeltürer)', value: 400 },
            { text: 'Welcher deutsche Ingenieur reichte im Jahr 1886 das Patent für das erste praxistaugliche Automobil mit Gasmotor ein?', answer: 'Carl Benz', value: 500 }
          ]
        }
      ]
    },
    {
      id: 'ai-quiz-general-hard',
      name: 'Allgemeinwissen (Schwer) 🧠',
      icon: '🏛️',
      categories: [
        {
          name: 'Geschichte & Antike 🏛️',
          questions: [
            { text: 'Welcher römische Feldherr und Diktator wurde an den Iden des März im Jahr 44 v. Chr. ermordet?', answer: 'Gaius Julius Caesar', value: 100 },
            { text: 'Welche uralte mesopotamische Keilschrift-Gesetzessammlung gilt als eines der ältesten geschriebenen Gesetzbücher der Erde?', answer: 'Codex Hammurapi', value: 200 },
            { text: 'In welchem Jahrhundert begann die Französische Revolution mit dem Sturm auf die Bastille?', answer: '18. Jahrhundert (1789)', value: 300 },
            { text: 'Welche antike Zivilisation besiegte die persischen Invasoren in den berühmten Schlachten von Marathon und Salamis?', answer: 'Griechen (Athener / Stadtstaaten)', value: 400 },
            { text: 'Wie hieß das oströmische Reich mit der Hauptstadt Konstantinopel, das bis ins Jahr 1453 bestand?', answer: 'Byzantinisches Reich (Byzanz)', value: 500 }
          ]
        },
        {
          name: 'Geografie 🗺️',
          questions: [
            { text: 'Welches wüstenreiche afrikanische Land beheimatet das legendäre Tal der Könige und die Pyramiden von Gizeh?', answer: 'Ägypten', value: 100 },
            { text: 'Welcher Fluss ist gemessen an seiner gewaltigen Wassermenge (nicht an der Länge) der größte Fluss der Erde?', answer: 'Amazonas', value: 200 },
            { text: 'Welcher europäische Staat besitzt die meisten aktiven Vulkansysteme und ist bekannt für seine Geysire und Gletscher?', answer: 'Island', value: 300 },
            { text: 'Welcher Binnensee ist flächenmäßig der größte See der Erde, obwohl sein Wasser salzig ist?', answer: 'Kaspisches Meer', value: 400 },
            { text: 'Welche eisige Meerenge trennt den asiatischen Kontinent (Sibirien) vom amerikanischen Kontinent (Alaska)?', answer: 'Beringstraße', value: 500 }
          ]
        },
        {
          name: 'Naturwissenschaften 🔬',
          questions: [
            { text: 'Welcher physikalische Begriff beschreibt den Widerstand, den ein Körper einer Änderung seiner Bewegung entgegensetzt?', answer: 'Trägheit (Inertia)', value: 100 },
            { text: 'Welches chemische Element hat die Ordnungszahl 1 und ist das häufigste Element im Universum?', answer: 'Wasserstoff (H)', value: 200 },
            { text: 'Welcher dänische Physiker entwickelte 1913 das bahnbrechende Atommodell mit diskreten Elektronenbahnen?', answer: 'Niels Bohr', value: 300 },
            { text: 'Wie nennt man den biologischen Prozess, bei dem Zellen Glukose unter Sauerstoffverbrauch in Energie umwandeln?', answer: 'Zellatmung (aerobe Atmung)', value: 400 },
            { text: 'Welches physikalische Prinzip besagt, dass man Ort und Impuls eines Teilchens nicht gleichzeitig exakt bestimmen kann?', answer: 'Heisenbergsche Unschärferelation', value: 500 }
          ]
        },
        {
          name: 'Kunst & Literatur 🎨',
          questions: [
            { text: 'Welcher spanische Maler gilt als Mitbegründer des Kubismus und malte das Antikriegsbild „Guernica“?', answer: 'Pablo Picasso', value: 100 },
            { text: 'Welcher Dichter schrieb das weltberühmte deutsche Drama „Faust. Eine Tragödie“?', answer: 'Johann Wolfgang von Goethe', value: 200 },
            { text: 'Welche weltberühmte italienische Skulptur aus weißem Marmor schuf Michelangelo zwischen 1501 und 1504?', answer: 'David', value: 300 },
            { text: 'Welcher russische Schriftsteller verfasste die monumentalen literarischen Meisterwerke „Krieg und Frieden“ sowie „Anna Karenina“?', answer: 'Leo Tolstoi', value: 400 },
            { text: 'Welcher Epoche der europäischen Kunstgeschichte (ca. 1600-1720) lassen sich Maler wie Caravaggio und Rembrandt zuordnen?', answer: 'Barock', value: 500 }
          ]
        },
        {
          name: 'Philosophie 💭',
          questions: [
            { text: 'Welcher antike griechische Philosoph war der Lehrer von Alexander dem Großen und Schüler von Platon?', answer: 'Aristoteles', value: 100 },
            { text: 'Welcher Aufklärungsphilosoph formulierte den berühmten lateinischen Satz „Cogito ergo sum“?', answer: 'René Descartes', value: 200 },
            { text: 'Welcher deutsche Philosoph forderte den Menschen auf, nach dem „kategorischen Imperativ“ zu handeln?', answer: 'Immanuel Kant', value: 300 },
            { text: 'Welcher griechische Denker begründete die Lehre der Skepsis und lebte der Legende nach bescheiden in einer Tonne?', answer: 'Diogenes (von Sinope)', value: 400 },
            { text: 'Wie nennt man das von Platon formulierte philosophische Gleichnis, das den Erkenntnisweg des Menschen beschreibt?', answer: 'Höhlengleichnis', value: 500 }
          ]
        }
      ]
    },
    {
      id: 'ai-quiz-animals',
      name: 'Wunderwelt der Tiere 🦁',
      icon: '🦁',
      categories: [
        {
          name: 'Raubtiere & Jäger 🦁',
          questions: [
            { text: 'Welches afrikanische Raubtier wird als „König der Tiere“ bezeichnet und lebt in Rudeln?', answer: 'Löwe', value: 100 },
            { text: 'Welches ist das schnellste Landsäugetier der Erde, das bei der Jagd über 100 km/h erreichen kann?', answer: 'Gepard', value: 200 },
            { text: 'Welche größte aller Katzenarten lebt in den Wäldern Asiens und besitzt ein markantes Streifenmuster?', answer: 'Tiger', value: 300 },
            { text: 'Welches arktische Raubtier ist das größte Landsäugetier der Erde und jagt vor allem Robben auf dem Packeis?', answer: 'Eisbär', value: 400 },
            { text: 'Welcher schlaue Meeresjäger gehört zur Familie der Delphine und wird auch als „Schwertwal“ bezeichnet?', answer: 'Orca (Killerwal)', value: 500 }
          ]
        },
        {
          name: 'Ozeane & Gewässer 🌊',
          questions: [
            { text: 'Welches größte lebende Tier der Erde filtert tonnenweise Krill durch seine Barten im Ozean?', answer: 'Blauwal', value: 100 },
            { text: 'Welcher wirbellose Meeresbewohner besitzt drei Herzen, blaues Blut und acht Tentakel?', answer: 'Krake (Oktopus)', value: 200 },
            { text: 'Welcher Fisch ist bekannt für seine giftigen Stacheln und kann sich bei Gefahr kugelförmig aufblasen?', answer: 'Kugelfisch', value: 300 },
            { text: 'Welches kleine, ungewöhnlich geformte Meerestier schwimmt aufrecht und wird von den Männchen ausgetragen?', answer: 'Seepferdchen', value: 400 },
            { text: 'Welches uralte, gepanzerte Reptil legt seine Eier an den Stränden ab, an denen es selbst geschlüpft ist?', answer: 'Meeresschildkröte', value: 500 }
          ]
        },
        {
          name: 'Vögel & Himmel 🦅',
          questions: [
            { text: 'Welcher majestätische Greifvogel gilt als „König der Lüfte“ und ist das Wappentier vieler Staaten?', answer: 'Adler (Steinadler)', value: 100 },
            { text: 'Welcher flugunfähige Vogel lebt in den eisigen Regionen der Antarktis und watschelt in Kolonien?', answer: 'Pinguin', value: 200 },
            { text: 'Welcher winzige Vogel kann als einziger rückwärts fliegen und schlägt seine Flügel extrem schnell?', answer: 'Kolibri', value: 300 },
            { text: 'Welcher große Laufvogel aus Afrika legt die größten Eier aller lebenden Vögel?', answer: 'Strauß', value: 400 },
            { text: 'Welcher nachtaktive Raubvogel kann seinen Kopf um bis zu 270 Grad drehen, um Beute zu erspähen?', answer: 'Eule (Uhu)', value: 500 }
          ]
        },
        {
          name: 'Insekten 🐜',
          questions: [
            { text: 'Welches fleißige Insekt produziert Honig und kommuniziert durch den sogenannten Schwänzeltanz?', answer: 'Biene (Honigbiene)', value: 100 },
            { text: 'Welches achtbeinige Tier spinnt Netze, um Beute zu fangen, und besitzt Kieferklauen?', answer: 'Spinne', value: 200 },
            { text: 'Welches Insekt verwandelt sich nach einem Puppenstadium von einer Raupe in ein wunderschönes, geflügeltes Wesen?', answer: 'Schmetterling', value: 300 },
            { text: 'Welches staatenbildende Insekt kann das Vielfache seines eigenen Körpergewichts tragen und baut Hügel im Wald?', answer: 'Ameise', value: 400 },
            { text: 'Welches winzige Insekt leuchtet in lauen Sommernächten durch Biolumineszenz im Hinterleib?', answer: 'Glühwürmchen (Leuchtkäfer)', value: 500 }
          ]
        },
        {
          name: 'Rekorde & Kurioses 🏆',
          questions: [
            { text: 'Welches Landsäugetier besitzt den längsten Hals der Erde, um Blätter von hohen Akazien zu fressen?', answer: 'Giraffe', value: 100 },
            { text: 'Welches australische Beuteltier ernährt sich fast ausschließlich von Eukalyptusblättern und schläft bis zu 20 Stunden am Tag?', answer: 'Koala', value: 200 },
            { text: 'Welches eierlegende Säugetier aus Australien besitzt einen Entenschnabel und einen Biberschwanz?', answer: 'Schnabeltier (Platypus)', value: 300 },
            { text: 'Welches extrem langsame Säugetier aus Südamerika verbringt fast sein ganzes Leben kopfüber in den Bäumen?', answer: 'Faultier', value: 400 },
            { text: 'Welches afrikanische Säugetier verbringt den Tag im Wasser, um seine Haut zu kühlen, und ist extrem territorial und gefährlich?', answer: 'Flusspferd (Nilpferd)', value: 500 }
          ]
        }
      ]
    },
    {
      id: 'ai-quiz-history',
      name: 'Weltgeschichte 📜',
      icon: '🌐',
      categories: [
        {
          name: 'Antike & Imperien 🏛️',
          questions: [
            { text: 'Welcher makedonische König baute eines der größten Reiche der Antike auf und eroberte das Perserreich?', answer: 'Alexander der Große', value: 100 },
            { text: 'Welche antike ägyptische Königin ging Bündnisse mit Julius Caesar und Marcus Antonius ein?', answer: 'Kleopatra', value: 200 },
            { text: 'Welches gigantische Reich zerfiel im Jahr 476 n. Chr. offiziell mit der Absetzung des Kaisers Romulus Augustulus?', answer: 'Weströmisches Reich (Rom)', value: 300 },
            { text: 'So hieß die über 6000 km lange antike Handelsroute, die China mit dem Mittelmeerraum verband.', answer: 'Seidenstraße', value: 400 },
            { text: 'Welcher karthagische Feldherr überquerte im Zweiten Punischen Krieg mit Kriegselefanten die Alpen?', answer: 'Hannibal (Barkas)', value: 500 }
          ]
        },
        {
          name: 'Mittelalter ⚔️',
          questions: [
            { text: 'Welcher italienische Seefahrer landete 1492 auf der Suche nach Indien in Amerika?', answer: 'Christoph Kolumbus', value: 100 },
            { text: 'Welcher fränkische König wurde im Jahr 800 von Papst Leo III. in Rom zum Kaiser gekrönt?', answer: 'Karl der Große', value: 200 },
            { text: 'Welche tödliche Pestepidemie löschte im 14. Jahrhundert fast ein Drittel der europäischen Bevölkerung aus?', answer: 'Der Schwarze Tod / Die Pest', value: 300 },
            { text: 'Welche französische Nationalheldin führte im Hundertjährigen Krieg Truppen an und wurde in Rouen verbrannt?', answer: 'Jeanne d\'Arc (Johanna von Orleans)', value: 400 },
            { text: 'Welches skandinavische Seefahrervolk landete um 1000 unter Leif Eriksson als erste Europäer in Nordamerika?', answer: 'Wikinger', value: 500 }
          ]
        },
        {
          name: 'Neuzeit & Kriege 💣',
          questions: [
            { text: 'Welcher französische General krönte sich 1804 selbst zum Kaiser und eroberte weite Teile Europas?', answer: 'Napoleon Bonaparte', value: 100 },
            { text: 'Der Untergang welches berühmten britischen Luxusdampfers im Jahr 1912 kostete über 1500 Menschen das Leben?', answer: 'Titanic', value: 200 },
            { text: 'Welches historische Ereignis von 1789 beendete die absolute Monarchie in Frankreich?', answer: 'Französische Revolution', value: 300 },
            { text: 'Welcher US-Präsident verkündete 1863 die Emanzipationserklärung zur Abschaffung der Sklaverei?', answer: 'Abraham Lincoln', value: 400 },
            { text: 'In welcher deutschen Stadt wurde 1945 das Abkommen über die Aufteilung Deutschlands beschlossen?', answer: 'Potsdam (Potsdamer Abkommen)', value: 500 }
          ]
        },
        {
          name: 'Kalter Krieg & Moderne 🛰️',
          questions: [
            { text: 'In welchem Jahr fiel die Berliner Mauer, was das Ende der deutschen Teilung einläutete?', answer: '1989', value: 100 },
            { text: 'Welches sowjetische Raumfahrt-Programm schickte 1957 mit Sputnik 1 den ersten künstlichen Satelliten ins All?', answer: 'Sputnik-Programm', value: 200 },
            { text: 'In welchem asiatischen Land eskalierte in den 1960ern ein Krieg zwischen dem kommunistischen Norden und dem Süden mit US-Beteiligung?', answer: 'Vietnam (Vietnamkrieg)', value: 300 },
            { text: 'Welche gefährliche Krise im Jahr 1962 brachte die Welt an den Rand eines Atomkriegs?', answer: 'Kubakrise', value: 400 },
            { text: 'Welcher sowjetische Staatschef leitete mit den Reformen Glasnost und Perestroika das Ende der Sowjetunion ein?', answer: 'Michail Gorbatschow', value: 500 }
          ]
        },
        {
          name: 'Persönlichkeiten 👤',
          questions: [
            { text: 'Welcher indische Freiheitskämpfer predigte gewaltfreien Widerstand gegen die britische Kolonialherrschaft?', answer: 'Mahatma Gandhi', value: 100 },
            { text: 'Welcher weltberühmte Bürgerrechtler hielt 1963 die historische Rede „I Have a Dream“ in Washington?', answer: 'Martin Luther King', value: 200 },
            { text: 'Welcher Bürgerrechtler war der erste schwarze Präsident Südafrikas nach dem Ende der Apartheid?', answer: 'Nelson Mandela', value: 300 },
            { text: 'Welche britische Königin regierte von 1837 bis 1901 und prägte ein ganzes Zeitalter der Expansion?', answer: 'Königin Victoria', value: 400 },
            { text: 'Welcher Physiker formulierte 1687 die Philosophiae Naturalis Principia Mathematica mit den Gravitationsgesetzen?', answer: 'Isaac Newton', value: 500 }
          ]
        }
      ]
    },
    {
      id: 'ai-quiz-lol',
      name: 'League of Legends 🎮',
      icon: '🌐',
      categories: [
        {
          name: 'Champions & Lore 🧙‍♂️',
          questions: [
            { text: 'Dieser blaue, runische Magier reist durch Runeterra, um die Weltgeheimnisse zu bewahren.', answer: 'Ryze', value: 100 },
            { text: 'Welcher Champion ist die verrückte, blauhaarige Schützin aus Zhaun, die Chaos in Piltover stiftet?', answer: 'Jinx', value: 200 },
            { text: 'Welcher Dämon des Flusses transportiert Reisende gegen einen verhängnisvollen Preis in seinem Schlund?', answer: 'Tahm Kench', value: 300 },
            { text: 'Welcher asiatisch inspirierte Wächter des Sandes und Wüstenschakal herrscht über Shurima?', answer: 'Nasus', value: 400 },
            { text: 'Wie heißt die antike Klinge der Düsteren, die von Aatrox geführt wird (Spezies)?', answer: 'Darkin', value: 500 }
          ]
        },
        {
          name: 'Fähigkeiten 🔥',
          questions: [
            { text: 'Wie heißt Lux\' weltberühmte Ultimate-Fähigkeit, die einen massiven Lichtstrahl abfeuert?', answer: 'Letzter Funke (Final Spark)', value: 100 },
            { text: 'Welcher Champion zieht Gegner mit seinem berüchtigten Raketengriff (Q) heran?', answer: 'Blitzcrank', value: 200 },
            { text: 'Welcher Champion springt mit seiner Ultimate „Klimax-Angriff“ (R) hoch in die Luft und stürzt als Meteor herab?', answer: 'Pantheon', value: 300 },
            { text: 'Welche passive Fähigkeit von Anivia lässt sie nach dem Tod als Ei wiederauferstehen?', answer: 'Reinkarnation', value: 400 },
            { text: 'Welcher Champion besitzt die Ultimate, mit der er Feinde in ein fünfeckiges Geistergefängnis sperrt?', answer: 'Thresh (Ultimate: Das Gefängnis / The Box)', value: 500 }
          ]
        },
        {
          name: 'Geografie 🗺️',
          questions: [
            { text: 'Auf welcher Map wird das klassische 5v5-Hauptspiel von League of Legends ausgetragen?', answer: 'Kluft der Beschwörer (Summoner\'s Rift)', value: 100 },
            { text: 'Wie heißt die hochentwickelte, schwebende Zwillingsstadt, die direkt über dem giftigen Zhaun liegt?', answer: 'Piltover', value: 200 },
            { text: 'Aus welcher eisigen Nordregion von Runeterra stammen Champions wie Ashe, Sejuani und Braum?', answer: 'Freljord', value: 300 },
            { text: 'Welche düstere Inselgruppe ist die Heimat des Nebels der Verdammnis und von Champions wie Hecarim und Kalista?', answer: 'Schatteninseln (Shadow Isles)', value: 400 },
            { text: 'Welches stolze, militärische Imperium, regiert von Swain, steht im ständigen Krieg mit Demacia?', answer: 'Noxus', value: 500 }
          ]
        },
        {
          name: 'Items & Dschungel ⚔️',
          questions: [
            { text: 'Welcher neutrale Drachenboss verleiht Teams nach dem vierten Kill eine permanente Drachenseele?', answer: 'Elementardrache (Drake)', value: 100 },
            { text: 'Welches mächtige Dschungelmonster erscheint nach 20 Minuten und verleiht den verstärkten Rückruf sowie Baron-Buff?', answer: 'Baron Nashor', value: 200 },
            { text: 'Welches legendäre Rüstungsitem belebt den Champion nach dem Tod mit einem Teil seines Lebens wieder?', answer: 'Schutzengel (Guardian Angel)', value: 300 },
            { text: 'Wie heißt der rote Dschungel-Buff, der normalen Angriffen Verbrennungsschaden und Verlangsamung verleiht?', answer: 'Brambleback-Buff (Red Buff)', value: 400 },
            { text: 'Welches magische Item entfernt alle Crowd-Control-Effekte und gewährt kurzzeitig Lauftempo?', answer: 'Quecksilberschärpe (Quicksilver Sash / QSS)', value: 500 }
          ]
        },
        {
          name: 'E-Sport 🏆',
          questions: [
            { text: 'Welcher südkoreanische Midlaner gilt als der beste Spieler aller Zeiten („Unkillable Demon King“) und gewann 5 Worlds-Titel?', answer: 'Faker (Lee Sang-hyeok)', value: 100 },
            { text: 'Welches erfolgreiche südkoreanische Team, angeführt von Faker, gewann die Worlds 2023 und 2024?', answer: 'T1 (SK Telecom T1)', value: 200 },
            { text: 'Welches europäische Team um Midlaner Caps dominierte 2019 und erreichte das Worlds-Finale?', answer: 'G2 Esports', value: 300 },
            { text: 'Wie heißt die offizielle europäische Profiliga von League of Legends?', answer: 'LEC (League of Legends EMEA Championship)', value: 400 },
            { text: 'Welcher Champion wurde beim legendären „xPeke Backdoor“-Play im Jahr 2013 genutzt, um die gegnerische Basis zu zerstören?', answer: 'Kassadin', value: 500 }
          ]
        }
      ]
    },
    {
      id: 'ai-quiz-fortnite',
      name: 'Fortnite Battle Royale 🎮',
      icon: '🌐',
      categories: [
        {
          name: 'Waffen & Items 🔫',
          questions: [
            { text: 'Welcher Trank lädt den Schild des Spielers um 50 Punkte auf?', answer: 'Großer Schildtrank (Big Pot)', value: 100 },
            { text: 'Welche höchste Seltenheitsstufe für Gegenstände hat die Farbe Gold?', answer: 'Legendär (Legendary)', value: 200 },
            { text: 'Welches Transportmittel lässt Spieler hoch in die Luft fliegen und gleiten, wenn sie darauf springen?', answer: 'Jumppad (Sprungfläche)', value: 300 },
            { text: 'Welcher Heilgegenstand heilt sowohl Kondition als auch Schild im Sekundentakt im Radius?', answer: 'Schlürfsaft / Chug Splash', value: 400 },
            { text: 'Welches tragbare Fass heilt sowohl Kondition als auch Schild komplett auf 100 % auf?', answer: 'Schlürffass (Chug Jug)', value: 500 }
          ]
        },
        {
          name: 'Orte & Geografie 🗺️',
          questions: [
            { text: 'Welcher legendäre, zentrale Ort mit vielen Hochhäusern war über viele Seasons hinweg der beliebteste Landepunkt?', answer: 'Tilted Towers', value: 100 },
            { text: 'Wie heißt der grüne, wässrige Sumpf-Ort, der für seine Schlürfsaft-Kanäle bekannt war?', answer: 'Slurpy Swamp', value: 200 },
            { text: 'Welcher friedliche Ort mit Wohnhäusern und Vorgärten war in der allerersten Fortnite-Map der Nord-Klassiker?', answer: 'Pleasant Park', value: 300 },
            { text: 'Welcher eisige Ort war der Hauptstützpunkt des Eiskönigs im südwestlichen Schneegebiet von Kapitel 1?', answer: 'Polar Peak', value: 400 },
            { text: 'Wie heißt die geheime Agentenbasis aus Kapitel 2 Season 2, die von Midas angeführt wurde?', answer: 'The Agency (Die Agentur)', value: 500 }
          ]
        },
        {
          name: 'Mechaniken 🧱',
          questions: [
            { text: 'Welches neutrale, lebendige Tier aus Holz, Stein und Metall muss man abbauen, um Loot zu erhalten?', answer: 'Vorratslama (Loot Lama)', value: 100 },
            { text: 'Wie lautet der offizielle Name des Sturm-Rands, der sich im Laufe des Spiels verkleinert?', answer: 'Die Zone / Der Sturm', value: 200 },
            { text: 'Welcher Modus deaktiviert das Bauen von Wänden, Rampen und Böden komplett?', answer: 'Null Bauen (Zero Build)', value: 300 },
            { text: 'Wie viele Materialien (Holz, Stein, Metall) kostet der Bau einer einzelnen Wand oder Rampe?', answer: '10', value: 400 },
            { text: 'Welches Feature aus Kapitel 2 ermöglicht es, besiegte Teammitglieder wieder ins Spiel zu holen?', answer: 'Neustart-Bus (Reboot Van)', value: 500 }
          ]
        },
        {
          name: 'Lore & Storyline 🌀',
          questions: [
            { text: 'Wie heißt der mysteriöse, riesige lila Würfel, der sich ab Season 5 über die Insel bewegte?', answer: 'Kevin (der Würfel)', value: 100 },
            { text: 'Wie heißt das mächtige, kreisförmige Energieobjekt im Zentrum der Insel, das die Realität zusammenhält?', answer: 'Nullpunkt (Zero Point)', value: 200 },
            { text: 'Welche mysteriöse Organisation unter der Führung von Genō kontrolliert die Schleife?', answer: 'Der Imagined Order (I.O.)', value: 300 },
            { text: 'Wie heißt die Gruppe aus sieben legendären Kriegern (darunter Der Fundament), die die Insel beschützen?', answer: 'Die Sieben (The Seven)', value: 400 },
            { text: 'Welches gewaltige Ingame-Event mit einer Rakete läutete in Season 4 die Ära der Live-Events ein?', answer: 'Der Raketenstart (The Rocket Launch)', value: 500 }
          ]
        },
        {
          name: 'Skins & Tänze 💃',
          questions: [
            { text: 'Welcher ikonische Skin mit einem gelben Bananenkörper gehört zu den bekanntesten Fortnite-Maskottchen?', answer: 'Peely (Schali)', value: 100 },
            { text: 'Wie heißt der allererste legendäre Skin aus Season 3, der an John Wick erinnert?', answer: 'Der Sensenmann (The Reaper)', value: 200 },
            { text: 'Welcher berühmte Standard-Emote, bei dem die Arme hin- und hergeschwungen werden, stammt von einem Rucksack-Jungen?', answer: 'Floss (Zahnseide-Tanz)', value: 300 },
            { text: 'Welcher Skin aus dem Kapitel 1 Season 4 Battle Pass ist ein lila leuchtender Omega-Gegenpart?', answer: 'Omega', value: 400 },
            { text: 'Welcher weltberühmte Rapper veranstaltete im April 2020 das Live-Konzert „Astronomical“ in Fortnite?', answer: 'Travis Scott', value: 500 }
          ]
        }
      ]
    },
    {
      id: 'ai-wlp-kleinanzeigen',
      name: 'Skurrile Kleinanzeigen 🏷️',
      icon: '🏷️',
      gameMode: 'was_letzte_preis',
      categories: [
        {
          name: 'Produkte',
          questions: [
            {
              text: 'Originalgetreue Nachbildung des Eiffelturms aus 14.000 Zahnstochern',
              description: 'In 200 Stunden liebevoll zusammengeklebt, ca. 1,40 m hoch. Nur Abholung, steht etwas schief.',
              platform: 'Kleinanzeigen',
              condition: 'Eigenbau',
              location: 'Köln',
              isNegotiable: true,
              value: 450,
              answer: 'Inseratspreis eines echten Hobby-Bastlers (450 € VB)'
            },
            {
              text: 'Angebissenes Toastbrot in Form von einem Fisch (sammlerwert)',
              description: 'Heute Morgen beim Frühstück entdeckt. Unikat! Vakuumverpackt für Sammler und Kunstliebhaber.',
              platform: 'Kleinanzeigen',
              condition: 'Gebraucht',
              location: 'Berlin',
              isNegotiable: false,
              value: 99,
              answer: 'Typischer Scherz- oder Mondpreis auf Kleinanzeigen (99 € Festpreis)'
            },
            {
              text: 'Vollständig erhaltene Diddl-Block-Sammlung (ca. 350 Blätter, 1999–2004)',
              description: 'Alle Blätter im Ordner, teilweise sogar noch mit Duft! Aus tierfreiem Nichtraucherhaushalt.',
              platform: 'Kleinanzeigen',
              condition: 'Sehr gut',
              location: 'Hamburg',
              isNegotiable: true,
              value: 85,
              answer: 'Nostalgie-Sammlung aus den frühen 2000ern (85 € VB)'
            },
            {
              text: 'Defekter Gaming-PC von 2012 ("Für Bastler, startet nicht mehr")',
              description: 'Ohne Festplatte, Grafikkarte fehlt, Lüfter klappert. "Kenner wissen, was der wert ist! Keine letzte Preis Anfragen."',
              platform: 'Kleinanzeigen',
              condition: 'Defekt',
              location: 'Dortmund',
              isNegotiable: false,
              value: 320,
              answer: 'Klassisch überteuerter Bastler-PC (320 €)'
            },
            {
              text: 'Lebensgroße Pappfigur von David Hasselhoff (90er Jahre Original)',
              description: 'Leichte Knickspuren am linken Knie, stand 15 Jahre im Partykeller. Absoluter Hingucker!',
              platform: 'Kleinanzeigen',
              condition: 'Gebraucht',
              location: 'München',
              isNegotiable: true,
              value: 65,
              answer: 'Vintage-Deko-Fundstück (65 € VB)'
            },
            {
              text: 'Massiver Eichen-Stammtisch (4 Meter) mit 10 Bierkrügen inklusive',
              description: 'Wiegt ca. 220 kg, muss aus dem 3. Stock ohne Aufzug selbst heruntergetragen werden.',
              platform: 'Kleinanzeigen',
              condition: 'Gebraucht',
              location: 'Stuttgart',
              isNegotiable: true,
              value: 280,
              answer: 'Günstig wegen Selbstabholung im 3. Stock (280 € VB)'
            },
            {
              text: 'Ungeöffnete Coca-Cola Dose von der Fußball-WM 1998 (Sammlerstück)',
              description: 'Inhalt vermutlich nicht mehr genießbar, aber perfekt für die Vitrine. Kein Versand ins Ausland.',
              platform: 'eBay',
              condition: 'Neu / OVP',
              location: 'Frankfurt',
              isNegotiable: false,
              value: 39,
              answer: 'Kleines Retro-Sammlerobjekt (39 €)'
            }
          ]
        }
      ]
    },
    {
      id: 'ai-wlp-snob',
      name: 'Luxus & Snob Edition 💎',
      icon: '💎',
      gameMode: 'was_letzte_preis',
      categories: [
        {
          name: 'Produkte',
          questions: [
            {
              text: 'Designer-Büroklammer aus 18-karätigem Gelbgold (Prada)',
              description: 'Minimalistischer Geldschein-Clip in Form einer klassischen Büroklammer mit eingraviertem Logo.',
              platform: 'Luxus-Shop',
              condition: 'Neu',
              location: 'Mailand',
              isNegotiable: false,
              value: 185,
              answer: 'Berühmte Prada-Büroklammer (~185 €)'
            },
            {
              text: 'Balenciaga "Trash Pouch" – Lederbeutel im Look eines blauen Müllsacks',
              description: 'Aus geschmeidigem Kalbsleder gefertigt, mit Kordelzug. Runway-Piece für höchste Ansprüche.',
              platform: 'Luxus-Shop',
              condition: 'Neu',
              location: 'Paris',
              isNegotiable: false,
              value: 1450,
              answer: 'Echter Designer-Ladenpreis (1.450 €)'
            },
            {
              text: 'Supreme-Ziegelstein (Original Roter Tonziegel mit Logo-Prägung)',
              description: 'Streng limitiertes Accessoire aus der Herbst/Winter-Kollektion. 100 % echter Backstein.',
              platform: 'Reseller',
              condition: 'Neu / OVP',
              location: 'New York',
              isNegotiable: false,
              value: 240,
              answer: 'Reseller-Marktwert für den Kult-Backstein (ca. 240 €)'
            },
            {
              text: 'High-End Audiophiles Ethernet-Kabel (1,5 Meter, "AudioQuest Diamond")',
              description: 'Massive Silberleiter und Carbon-Abschirmung für "kristallklare digitale Datenübertragung".',
              platform: 'HiFi-Shop',
              condition: 'Neu',
              location: 'Online',
              isNegotiable: false,
              value: 1299,
              answer: 'Echter Listenpreis für 1,5 m LAN-Kabel (1.299 €)'
            },
            {
              text: 'Tiffany & Co. Konservendose aus Sterling-Silber (Stiftehalter)',
              description: 'Handgefertigte Dose aus 925er Sterling-Silber, inspiriert von Alltagsgegenständen.',
              platform: 'Luxus-Shop',
              condition: 'Neu',
              location: 'London',
              isNegotiable: false,
              value: 1150,
              answer: 'Tiffany "Everyday Objects" Blechdose aus Silber (1.150 €)'
            },
            {
              text: 'Apple Mac Pro Rollen-Kit (4 Edelstahl-Rollen für den PC-Tower)',
              description: 'Speziell gefertigte Edelstahl- und Gummiräder zum leichten Verschieben des Mac Pro.',
              platform: 'Apple Store',
              condition: 'Neu',
              location: 'Online',
              isNegotiable: false,
              value: 849,
              answer: 'Offizieller Apple-Shop-Preis für 4 Rollen (849 €)'
            },
            {
              text: 'Kopi Luwak "Katzenkaffee" Geschenkbox (250g ganze Bohnen)',
              description: 'Einer der teuersten Kaffees der Welt aus Indonesien, handverlesen und schonend geröstet.',
              platform: 'Feinkost',
              condition: 'Neu',
              location: 'Online',
              isNegotiable: false,
              value: 149,
              answer: 'Luxus-Kaffeebohnen für 250g (ca. 149 €)'
            }
          ]
        }
      ]
    }
  ];

  for (const q of quizzes) {
    const categoriesJson = JSON.stringify(q.categories);
    const gameMode = q.gameMode || 'jeopardy';
    await db.run(`
      INSERT INTO quizzes (id, name, user_email, categories, icon, game_mode, is_complete, is_public)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET 
        name=excluded.name, 
        categories=excluded.categories, 
        icon=excluded.icon,
        game_mode=excluded.game_mode,
        is_complete=excluded.is_complete, 
        is_public=excluded.is_public
    `, [q.id, q.name, aiEmail, categoriesJson, '🌐', gameMode, 1, 1]);
  }

  // Clean up any AI-seeded quizzes that are no longer present in the seed list
  const activeAiQuizIds = quizzes.map(q => q.id);
  if (activeAiQuizIds.length > 0) {
    const placeholders = activeAiQuizIds.map(() => '?').join(',');
    await db.run(`
      DELETE FROM quizzes 
      WHERE user_email = ? AND id NOT IN (${placeholders})
    `, [aiEmail, ...activeAiQuizIds]);
  }
}

module.exports = { getDatabase };
