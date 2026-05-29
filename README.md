		Documentatie Proiect Testare Sistemelor Software
			    Ungureanu Dan-Andrei, grupa 344
          - T11 Analiza si testarea strategiilor in jocuri bazate pe decizii - 



1. Descrierea jocului
	Am ales un joc pe care intentionez sa il dezvolt in viitorul apropiat, iar tema 11 a oferit o ocazie destul de buna pentru a pune bazele / a testa performanta unui jucator AI.
	Jocul este numit Battlefleet, si are la baza jocul Battleships,la care am adaugat elemente care mi s-au parut interesante din alte jocuri (Civilization VI, Heores of Might and Magic). Battleships a avut succes intrucat pune mare accent pe deceptie si pe informatie incompleta, fiind un joc atat strategic, cat si distractiv. Varianta mea extinde aceste doua concepte. Doi jucatori isi coordoneaza flotele pe o harta hexagonala alcatuita din mai multe tile-uri tot de forma hexagonala. In fiecare tura, amandoi jucatorii au dreptul sa actioneze cu fiecare nava din flota. Scopul este distrugerea flotei adverse.
	Se disting 3 tipuri de vapoare: Destroyer, Cruiser si Battleship, fiecare cu un anumit set de atribute: HP, Damage, raza vizuala, raza de atac, puncte de miscare per tura, initiativa. Initiativa este un atribut preluat din Heroes of Might and Magic, care ajuta la stabilirea ordinii in care unitatile isi efectueaza tura. Vapoarele cu initiativa mare actioneaza primele, urmate descrescator de celelalte. Fiecare vapor are proprietatile gandite astfel incat sa indeplineasca un rol.
In cazul unei eventuale lansari pe piata, acest joc ar beneficia de un jucator AI autonom, fie in cazul unui playerbase insuficient la lansare, fie in cazul in care jucatorii devin prea rasfirati din cauza nivelului diferit de gameplay.

	2. Provocarea
Provocarea consta in balansarea nevoii unui jucator AI bun sau, cel putin credibil, dar si a costurilor de procesare, avand in vedere ca jocul ar intra in categoria indie si nu ar beneficia de resurse extinse. Astfel, am incercat dezvoltarea atat a unui model rapid, care ia decizii doar in baza informatiilor pe care le are direct la dispozitie, dar si a unui model care consulta un knowledge base pentru a-si valida optiunile.
	Fiecare din aceste modele are doua ‘personalitati’: una care foloseste doar informatii la care ar avea acces si un jucator uman (vede numai in raza vizuala a vapoarelor sale) si una omniscienta, care are in permanenta vizibilitate asupra intregii harti.



3. Modelele
Primul model, denumit dupa amiralul Halsey, foloseste o euristica pentru a evalua miscarile disponibile in tura curenta. Folosind aceasta euristica se calculeaza scorul fiecarei miscari, in functie de elemente precum: cata viziune in plus ar aduce mutarea vaporului in noua pozitie, ce posibilitati de atac ofera noua pozitie, cat de expus este vaporul in noua pozitie. Fiecare nava, in functie de tipul sau, interpreteaza diferit aceste avantaje pe baza unor ponderi. Destroyer-ele sunt nave rapide, dar fragile, menite sa extinda viziunea flotei fara a se pune insa in pericol. Cruiser-ele extind atat viziunea, dar poseda si armament decent. Battleship-urile prioritizeaza sa se afle in pozitii bune pentru a lovi navele inamice, si trateaza cu mai putina importanta pericolul intrucat beneficiaza de un HP pool mare.

	Al doilea model, Nimitz, foloseste in mare parte aceeasi euristica, insa are viziune asupra intregii harti. Acesta foloseste navele rapide pentruu a confirma pozitia adversarului, in ideea de a da dovada de credibilitate atunci cand se confrunta cu un adversar uman (in multe jocuri de strategie, avantajul omniscientei AI-ului provoaca frustrare, ceea ce as dori, pe cat posibil, sa evit in jocul meu). 
	
	Yamamoto foloseste viziune limitata (ca Halsey) insa beneficiaza de un knowledge base in spate pe care il consulta atunci cand isi decide miscarea. Knowledge base ul este alcatuit pe baza a 2000 de jocuri simulate in scenarii Halsey vs Halsey si Halsey vs Nimitz. 
In loc sa retina fiecare pozitie exacta de pe harta (idee folosita de sisteme precum Chess Engine-uri), sistemul comprima fiecare situatie intr-un bucket abstract: o descriere la nivel inalt-mediu a contextului in care se afla nava - tipul navei, nivelul de HP, cati inamici se afla in jur si cati dintre ei se afla in raza de atac, nivelul de HP al flotei fata de momentul jocului. Aceasta abstractizare permite reducerea unui spatiu de stari de altfel imens intr-unul gestionabil, astfel ca situatii similare din punct de vedere strategic ajung in acelasi bucket.
	Pentru fiecare bucket, knowledge base-ul stocheaza valoarea medie a fiecarui tip de actiune  (atatc / avansare / retragere / repozitionare) care a fost aleasa in situatia respectiva. Valoarea este calculata din rezultatul final al jocului (+1 victrie, -1 infrangere, 0 remiza), asupra caruia se aplica o formula de discount de 0.9 ^ nr-ul de runde pana al finalul jocului respectiv. Astfel, miscarile mai apropiate de final cantaresc mai mult decat cele de la inceput.
Yamamoto foloseste tot euristica lui Halsey in a-si alege miscarile, insa consulta si valoarea tipului respectiv de actiune din bucket-ul curent, ajustand euristica. 
