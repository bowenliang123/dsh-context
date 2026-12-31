![Aperçu social](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/social-preview.png)

# dsh-context

[简体中文](https://github.com/bowenliang123/dsh-context/blob/main/README.md) · [English](https://github.com/bowenliang123/dsh-context/blob/main/README_en.md) · [日本語](https://github.com/bowenliang123/dsh-context/blob/main/README_ja.md) · [Español](https://github.com/bowenliang123/dsh-context/blob/main/README_es.md) · [Français](https://github.com/bowenliang123/dsh-context/blob/main/README_fr.md) · [Deutsch](https://github.com/bowenliang123/dsh-context/blob/main/README_de.md) · [Русский](https://github.com/bowenliang123/dsh-context/blob/main/README_ru.md) · [Português](https://github.com/bowenliang123/dsh-context/blob/main/README_pt.md)

[![NPM Downloads](https://img.shields.io/npm/d18m/dsh-context?logo=npm&logoColor=red&label=npm%20downloads)](https://www.npmjs.com/package/dsh-context)
[![Étoiles GitHub](https://img.shields.io/github/stars/bowenliang123/dsh-context?style=social)](https://github.com/bowenliang123/dsh-context)
[![dshfind](https://dshfind.com/api/badge/bowenliang123/dsh-context)](https://dshfind.com/en/plugins/bowenliang123/dsh-context?ref=badge)

**Le meilleur [plugin DeepSeek Harness](https://www.deepseek.com/harness/) pour analyser et gérer le contexte de l’agent.**

> **Recommandé officiellement par DeepSeek Harness** — voir l’article WeChat [DeepSeek Harness: Growing Together with Our Plugin Community](https://mp.weixin.qq.com/s/xqyrRaiBpIcf0jeJzP7W0g) (en chinois) et la [publication sur X](https://x.com/DeepSeekHarness/status/2119431663642153128).

> Recommandé et étoilé par les membres de l’équipe DeepSeek Harness [@tianyicui](https://github.com/tianyicui) et [@turtle1999](https://github.com/turtle1999) — voir [cette publication sur X](https://x.com/tianyi/status/2105256532657267119).

[`dsh-context`](https://www.npmjs.com/package/dsh-context) offre des fonctionnalités complètes de gestion du cycle de vie du contexte.

- **Page Analyse du contexte** — la vue d’ensemble intersessions sous forme de panneau de premier niveau dans la barre latérale, aux côtés de Plugins et des tâches d’automatisation : bande d’indicateurs clés avec graphique d’utilisation des tokens et des coûts sur 7 jours, carte thermique d’activité, anneau de composition agrégée et cartes de session filtrables permettant d’accéder directement à chaque session.
- **Onglet Contexte** — un tableau de bord graphique des statistiques, de la composition, de la chronologie, des événements, des messages et des commandes du contexte de DeepSeek Harness.
- **Onglet Flotte** — la page dédiée à la famille d’agents : le contexte ajouté et son usage, ainsi que l’agent actuel, ses parents et tous ses sous-agents, chacun avec sa propre carte en direct.
- **Panneau Contexte** — le même tableau de bord sous forme d’onglet dans la barre latérale droite : sélectionnez **Contexte** dans la page de guide de la barre latérale pour ouvrir le panneau à côté du chat, avec le réseau d’agents inclus.
- **Commande `/context`** — la commande slash affiche le modèle de contexte pour examiner la composition actuelle du contexte et son évolution récente.

▶️ **Présentation vidéo de 4 minutes** — [regarder sur Bilibili](https://www.bilibili.com/video/BV1bn4K6TEEV/) (en chinois).

[![dsh-context et DeepSeek Harness : composition du contexte, évolution et équipes multi-agents](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/video-cover.jpg)](https://www.bilibili.com/video/BV1bn4K6TEEV/)

## ❤️ Sponsors

> [Vous voulez apparaître ici ?](mailto:liang.bowen.123@qq.com)

<details open>
<summary>Cliquer pour replier</summary>

Merci à ces sponsors de soutenir le développement continu de dsh-context :

| Sponsor                                                                                                                                                                                                                                                                  | À propos                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [<img src="https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/sponsors/zilliz-cloud.png" alt="Zilliz Cloud" width="96" height="96">](https://dsh-context.dev/c/zilliz-cloud)                                                                                | **Zilliz Cloud**<br>Base de données vectorielle entièrement gérée de l’équipe de Milvus, pour bases de connaissances, recherche sémantique et mémoire des agents. **[Essai gratuit →](https://dsh-context.dev/c/zilliz-cloud)**                                                                                                                                                               |
| [<img src="https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/sponsors/fastai.png" alt="FastAI" width="96" height="96">](https://dsh-context.dev/c/fastai)                                                                                                  | **FastAI**<br>API LLM d’entreprise via les canaux partenaires d’Alibaba Cloud et Tencent Cloud, avec paiements d’entreprise et facturation ; un million de tokens offerts et DeepSeek à −30 % à l’inscription. **[S’inscrire →](https://dsh-context.dev/c/fastai)**                                                                                                                           |
| [<img src="https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/sponsors/modelgo.png" alt="ModelGo" width="96" height="96">](https://modelgo.ai/?utm_source=dsh-context&utm_medium=sponsorship&utm_content=readme&campaign_id=dsh-context&ad_group_id=readme) | **ModelGo**<br>API de modèles d’IA d’entreprise avec une seule clé pour Claude, GPT, Gemini, DeepSeek et d’autres modèles populaires et multimodaux ; 40 % de réduction sur DeepSeek V4.1 Flash et jusqu’à 25 $ au premier rechargement. **[S’inscrire →](https://modelgo.ai/?utm_source=dsh-context&utm_medium=sponsorship&utm_content=readme&campaign_id=dsh-context&ad_group_id=readme)**  |
| [<img src="https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/sponsors/modelflare.png" alt="Modelflare" width="96" height="96">](https://dsh-context.dev/c/modelflare)                                                                                      | **Modelflare**<br>Tous les modèles GPT dès 1,5 % du prix officiel (recharge de 20 $ pour débloquer), groupe promo Claude à 0,1× (recharge de 50 $) et plus de 200 modèles à pleine performance, jusqu’à 65 % de réduction sur les modèles chinois ; 0,25 $ offerts à l’inscription, remboursement sous 24 h et factures disponibles. **[S’inscrire →](https://dsh-context.dev/c/modelflare)** |
| [<img src="https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/sponsors/88api.png" alt="88API" width="96" height="96">](https://dsh-context.dev/c/88api)                                                                                                     | **88API**<br>Une seule clé pour Claude, GPT, Gemini et d’autres modèles de premier plan ; facturation à l’usage et factures disponibles. **[S’inscrire →](https://dsh-context.dev/c/88api)**                                                                                                                                                                                                  |
| [<img src="https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/sponsors/subrouter.png" alt="SubRouter" width="96" height="96">](https://dsh-context.dev/c/subrouter)                                                                                         | **SubRouter**<br>Une seule clé pour des centaines de modèles dont Claude, GPT, Gemini et DeepSeek, à des prix inférieurs aux tarifs officiels, avec 1 000 000 de tokens offerts à l’inscription. **[S’inscrire →](https://dsh-context.dev/c/subrouter)**                                                                                                                                      |
| [<img src="https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/sponsors/cheso.png" alt="Cheso AI" width="96" height="96">](https://dsh-context.dev/c/cheso)                                                                                                  | **Cheso AI**<br>La plateforme créative IA de Tencent réunissant agents et canevas interactif pour présentations, affiches, créations 3D et vidéos animées, avec plus de 2 000 crédits IA offerts à l’inscription. **[S’inscrire →](https://dsh-context.dev/c/cheso)**                                                                                                                         |

</details>

## Installation / Mise à jour

### Installer sur DeepSeek Harness web ou de bureau

Saisissez `dsh-context` dans le champ de recherche de l’assistant **Ajouter un plugin**, puis cliquez sur **Installer** :

![Assistant Ajouter un plugin](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/add-plugin-wizard.png)

### Installer avec la CLI `dsh`

Installez le plugin [`dsh-context`](https://www.npmjs.com/package/dsh-context) depuis [DeepSeek Harness](https://www.npmjs.com/package/@deepseek-ai/dsh) :

```sh
dsh plugin --profile web add dsh-context
```

Ou mettez à jour le plugin `dsh-context` :

```sh
dsh plugin --profile web update dsh-context@latest
```

Démarrez ensuite l’interface web avec `dsh web`. Aucune compilation ni aucun redémarrage nécessaire.

## Utilisation

Cinq interfaces, un même récit : ce que votre agent emporte avec lui, comment il en est arrivé là et ce qu’il en a fait :

| Emplacement                  | Ce que vous obtenez                                                                                                                                                                                               |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Page Analyse du contexte** | Toutes les sessions en un coup d’œil : utilisation, coût, succès du cache, activité quotidienne et profils de contexte par session, filtrés par plage, jour, groupe ou recherche, avec accès en un clic.          |
| **Onglet Contexte**          | Le tableau de bord complet : statistiques, composition, chronologie par requête, événements, activité des fichiers et exécutions de commandes, dans chaque session.                                               |
| **Onglet Flotte**            | Contexte ajouté et usage des tokens, réseau d’agents, collaboration entre agents, tâches et événements.                                                                                                           |
| **Commande `/context`**      | Une fenêtre modale centrée avec la même composition et le même navigateur de contexte, sans quitter le chat.                                                                                                      |
| **Carte Préférences**        | Les valeurs par défaut de chaque utilisateur : entrée du panneau, plage d’Analyse du contexte, chronologie et tris par défaut, ainsi que préfixe et suffixe de l’invite système ajoutés autour de chaque session. |

## 🗂️ La page Analyse du contexte

Cliquez sur **Analyse du contexte** dans la liste des panneaux de la barre latérale, au même niveau que **Plugins** et **Tâches d’automatisation** ; la page s’ouvre en pleine largeur dans la colonne centrale :

![La page Analyse du contexte](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/context-dashboard.png)

| Section                                 | La question à laquelle elle répond                                                                                                                                                                                                                                                                                                                                             |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Bande d’indicateurs clés**            | Quelle est mon utilisation ? Sessions actives dans la plage choisie (aujourd’hui / 7 j / 30 j), avec tokens facturés, coût estimé, taux de succès du cache et tours répartis selon le jour de début de chaque étape ; les exécutions d’outils et le temps actif couvrent toute la durée de vie de ces sessions et de leurs sous-agents, en cohérence avec la carte des durées. |
| **Graphique d’utilisation sur 7 jours** | Quand ai-je dépensé quoi ? Les tokens facturés et le coût estimé de chacun des 7 derniers jours forment une paire de barres, regroupés selon le jour de début de chaque requête dans sa session, et non selon le dernier jour d’activité de la session.                                                                                                                        |
| **Carte thermique d’activité**          | Quand est-ce que je travaille réellement ? Les tokens facturés quotidiennement au cours des 8 dernières semaines ; cliquez sur un jour pour filtrer les sessions et limiter les trois cartes de totaux à ce jour.                                                                                                                                                              |
| **Chargements de compétences**          | Quelles compétences ai-je chargées, à quelle fréquence et à quand remonte leur dernier chargement ? Les chargements de la plage par compétence ; cliquez sur l’une pour filtrer les sessions qui l’ont chargée.                                                                                                                                                                |
| **Appels d’outils**                     | Quels outils ont été exécutés, à quelle fréquence et à quand remonte leur dernière exécution ? Les exécutions de la plage par outil, issues du registre quotidien ; cliquez sur l’un pour filtrer les sessions qui l’ont exécuté.                                                                                                                                              |
| **Exécutions de commandes**             | Quels programmes ont été exécutés, à quelle fréquence et à quand remonte leur dernière exécution ? Les exécutions de commandes de la plage par programme, comptabilisées au moment de leur envoi ; cliquez sur l’un pour filtrer les sessions qui l’ont exécuté.                                                                                                               |
| **Entrée des paramètres**               | La puce dans l’en-tête de la page : le même accès contrôlé aux préférences de ce plugin que celui de la carte Informations sur le plugin de l’onglet Contexte.                                                                                                                                                                                                                 |
| **Composition du contexte**             | Où sont allés les tokens facturés de la plage choisie, répartis selon les catégories facturées de la carte Tokens : appels d’outils, raisonnement, réponses, etc.                                                                                                                                                                                                              |
| **Cartes de session**                   | Le profil de chaque session sous les quatre cartes : anneau de composition, tokens facturés, tours, coût et fil d’Ariane du groupe d’espaces de travail ou du projet ; triées par date, tokens ou taille du contexte, avec recherche et regroupement par espace de travail. Un clic sur une carte ouvre la session.                                                            |

## 📊 L’onglet Contexte

Ouvrez une session et cliquez sur l’onglet **Contexte** :

![Vue d’ensemble du panneau Contexte](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/context-overview.png)

| Carte                        | La question à laquelle elle répond                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Statistiques du contexte** | Tours, étapes, saisies humaines et appels d’outils en direct, ainsi qu’un coût estimé à partir des tarifs publics de models.dev ; survolez le `?` pour voir les tarifs par million de tokens. Seul DeepSeek distingue les heures pleines et creuses : ses tarifs affichés correspondent aux heures creuses et les périodes de pointe sont facturées à 2×.                                                                                                                                                                                                                                                                                                        |
| **Statistiques des tokens**  | Où sont allés les tokens facturés : le même total que la ligne de statistiques du chat sous l’éditeur, réparti entre invite système, schémas d’outils, messages utilisateur, contexte injecté, injections de compétences, appels d’outils, raisonnement et réponses. Les appels d’outils regroupent leurs noms et arguments, rejoués dans l’invite et générés dans la sortie, ainsi que les résultats renvoyés par ces outils ; les réponses isolent le texte des réponses du modèle dans le même contenu de l’assistant et la même sortie ; le raisonnement isole de la même façon sa réflexion ; le taux de succès du cache de la session figure dans le coin. |
| **Statistiques de durée**    | Comment le temps actif se répartit entre les appels au modèle, les exécutions d’outils et la surcharge.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **Contexte actuel**          | Ce que contient la fenêtre _en ce moment même_.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **Chronologie du contexte**  | La taille de chaque requête et son histoire.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **Navigateur de contexte**   | À partir de quoi chaque requête a été _réellement_ assemblée.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **Événements de contexte**   | Quand et pourquoi la fenêtre a changé.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **Activité des fichiers**    | Ce que l’agent a _fait_ à vos fichiers.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **Exécutions de commandes**  | Ce que l’agent a exécuté, comment chaque exécution s’est terminée et sur quels programmes il s’est appuyé.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

L’estimation des coûts suit un ensemble de règles documenté : [Comment les tarifs des modèles sont associés](docs/model-pricing-mapping.md).

L’occupation et la composition principales lisent les **mêmes projections officielles du compteur de tokens que l’anneau de contexte de l’éditeur de chat** (`contextPressure` / `contextBreakdown`), de sorte que les chiffres correspondent toujours à ceux de l’anneau ; le pourcentage de la carte représente cette même occupation, affichée avec une décimale.

La cellule Réseau d’agents de la carte **Statistiques du contexte**, qui indique les tokens facturés et le coût estimé de toute la famille, ouvre l’onglet **Flotte**. Ses pastilles Entrées / Sorties sont également des liens : **Saisies humaines** ouvre le **navigateur de contexte** sur vos messages, tandis que **Lus / Écrits / Recherchés / Images** ouvre la carte **Activité des fichiers** avec le type correspondant sélectionné.

### Statistiques du contexte

#### Statistiques des tokens et Statistiques de durée

![Statistiques des tokens et Statistiques de durée](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/token-stats-and-timing-stats.png)

#### Statistiques du contexte

![Statistiques du contexte](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/context-stats.png)

### 🧱 Contexte actuel — contenu actuel de la fenêtre de contexte

![Carte Contexte actuel](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/current-context.png)

Une barre empilée à six couleurs comparée à la fenêtre complète du modèle, les deux masques hachurés à la fin représentant la réserve de compaction automatique : sa marge, puis la fenêtre de sortie réservée à la requête. Elle présente l’invite système, les schémas d’outils, les messages utilisateur, le contexte injecté, les réponses de l’assistant et les résultats d’outils, chacun avec son nombre approximatif de tokens et sa part. Lorsqu’une conversation commence à se dégrader, c’est ici que vous voyez _quelle partie_ en est responsable.

### 📈 Chronologie du contexte — croissance et évolution du contexte par tour ou par étape

![Chronologie du contexte avec le résumé d’étape](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/context-timeline.png)

Une barre empilée par requête au modèle, plus précise qu’une barre par message, pour observer la croissance de la fenêtre tour après tour :

- **✨ Résumé d’étape** — trois lignes en langage clair sous le graphique : **Utilisateur** rappelle le message qui a ouvert le tour, **Entrée** énumère ce qui vient d’entrer, généralement les résultats des outils précédents, et **Réponse** montre la réponse et/ou les outils appelés. Cliquez sur une ligne pour ouvrir ce message précis dans le navigateur de contexte.
- **Drapeaux d’événements** — compaction, élagage, injection de compétence, création de sous-agent, interaction entre agents et changement de modèle, création/atteinte d’objectif et de tâche d’équipe, ajout/fin de tâche, questions à l’utilisateur, utilisation de l’ordinateur, ainsi que l’étape la plus longue et le plus fort saut de contexte, arborent chacun leur icône sur l’étape concernée ; un mât en pointillés descend jusqu’à la ligne de base, survolez pour lire, cliquez pour ouvrir l’étape. La vue d’ensemble regroupe les événements proches en un drapeau agrégé qui ramène directement à son étape.
- **Lisez-le à votre façon** — granularité **Étape / Tour**, **Total** pour la composition cumulée ou **Delta** pour la variation signée de chaque requête, avec défilement horizontal sur toute la session. En mode Delta, la croissance s’accumule au-dessus de la ligne de base et une compaction plonge en dessous :

![Chronologie du contexte en mode Delta](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/history-delta.png)

- **Vue d’ensemble** — un bouton compresse toute la session, étapes ou tours, dans la largeur du panneau sous forme de ruban empilé continu : chaque baisse due à une compaction et chaque changement de composition en un coup d’œil, sans chargement supplémentaire. La molette zoome horizontalement autour du pointeur, Maj+molette ou un geste horizontal déplacent la vue, et la pastille ×N réajuste à la largeur. Des repères indiquent les quartiles et toute la plage ; survolez pour parcourir, survolez une bande pour mettre cette catégorie en évidence sur tout le ruban ; cliquez pour fixer l’étape et ouvrir la catégorie de cette bande dans le navigateur. Cette vue est mutuellement exclusive avec les modes DNA et Adaptatif.
- **Survol et fixation** — parcourez pour obtenir une infobulle instantanée ; cliquez pour fixer la répartition complète, avec les valeurs réelles **Invite / Sortie / Cache** signalées par le fournisseur à côté des estimations.
- **Liaison en direct** — survoler une barre prévisualise le contexte assemblé de cette étape dans le navigateur de contexte à côté du graphique ; quitter le graphique rétablit votre propre sélection.

### 🧭 Navigateur de contexte — ouvrez la boîte de n’importe quelle requête

Choisissez **En direct** ou toute étape conservée, puis parcourez les éléments à partir desquels cette requête a été assemblée : sept catégories réductibles se développent en une ligne par élément avec son coût en tokens, et chaque élément se développe à son tour pour révéler son **contenu réel** : invite système, schéma JSON de chaque outil, texte des messages, raisonnement, arguments des outils et sorties des outils. Le contenu des compétences, catalogue des compétences disponibles, invocations `/skill` et chargements de l’outil `skill`, possède sa propre catégorie **Injections de compétences**, afin que l’empreinte contextuelle d’une compétence discrète ne puisse pas se cacher dans les catégories du contexte injecté et des résultats d’outils.

- **Invite système en blocs** — dépliez la catégorie System Prompt pour lire l’invite en vigueur comme un document : chaque bloc porte un badge ordinal en haut à droite, le corps est rendu en Markdown et les blocs mis à jour affichent un diff par ligne à gauche (l’ancienne ligne − adjacente à la nouvelle +, les lignes inchangées en place). Brut et Markdown partagent les mêmes rails et la copie correspond à ce que vous voyez :

![Invite système en blocs avec numéros par bloc et diff par ligne](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/context-browser-system-prompt.png)

- **Qui fournit chaque outil** — chaque ligne de schéma d’outil comporte une puce de source établie au mieux : packages propriétaires `tool-*`, packages de fonctionnalités `dsh-*`, proxys `mcp:<server>` ou plugin exact suivi en direct depuis `tools.register()`. Triez par **taille / nom** et filtrez chaque catégorie selon ses propres champs de recherche :

![Schémas d’outils avec puces de source, filtre et tri](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/context-browser-tools.png)

- **Filtrez les réponses de l’assistant par type** — le champ de recherche de la catégorie de l’assistant comporte les puces **Raisonnement / Outils / Réponse**, chacune comptant les réponses de ce type dans les résultats de recherche actuels, sachant qu’une réponse peut en comporter plusieurs ; cliquez sur l’une pour ne conserver que les réponses correspondantes, puis de nouveau pour effacer le filtre :

![Réponses de l’assistant avec puces de filtre par type](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/context-browser-assistant-kinds.png)

- **Les résultats d’outils ouvrent l’appel complet** — le nom et les arguments de l’outil avec son statut **OK/erreur**, le corps du résultat avec le nombre de lignes et un bouton **Brut / Markdown** :

![Résultat d’outil développé avec sélecteur Brut/Markdown](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/context-browser-tool-result.png)

- **Les pièces jointes s’affichent sous forme de cartes ordonnées** — les blocs `image` et `file` d’un message sont réunis dans l’ordre où le message les transporte, avec une carte chacun : les images ont une miniature, leurs dimensions, leur taille stockée et l’estimation officielle de DeepSeek en tokens ; les autres fichiers ont leur glyphe de type, leur extension et leur taille stockée. Un clic ouvre la pièce jointe dans la colonne d’aperçu de dsh, avec visionneuses Markdown, code, PDF, bureautique et image, sous le nom réel du fichier :

![Cartes de pièces jointes image avec dimensions, taille stockée et estimation en tokens](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/context-browser-images.png)

- **Comparaison avec le tour précédent** — des badges de delta signés par catégorie, `+N` éléments et `±Nk` tokens, indiquent d’un coup d’œil ce qu’un tour a ajouté ou récupéré. Les étapes antérieures à une compaction sont reconstruites à partir de l’archive des messages supprimés, et la carte l’indique lorsque la composition d’une étape n’est qu’approximative.

- **Le mode DNA déploie tout le contexte à plat** — la barre dessine une bande par élément dans l’ordre de lecture du modèle et, en dessous, ces mêmes éléments forment une liste plate avec le message le plus récent en haut ; le modèle lisant du plus ancien au plus récent, la liste présente cet ordre de bas en haut. Chaque ligne indique sa position dans l’invite (`#12`), sa catégorie, l’étape qui l’a introduite et son coût en tokens, puis se développe pour afficher le même contenu complet ; les schémas d’outils et l’invite système ferment la liste sous forme de deux lignes de groupe. La carte s’aligne exactement sur les cartes de composition et de chronologie adjacentes : une session entièrement aplatie défile à l’intérieur au lieu d’envahir la page.

### ⚡ Événements de contexte — quand et pourquoi la fenêtre a changé

![Événements de contexte avec une compaction](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/context-events.png)

Chaque injection, compaction, élagage, changement de modèle et activation ou désactivation du mode Plan est étiqueté avec son producteur, fichier d’instructions, identifiant de plugin ou nom de compétence, son delta net de tokens, les compactions indiquant ce qu’elles ont récupéré, son tour ou son étape et son heure. Les puces **Tous / Injection / Compaction / Élagage / Changement de modèle** filtrent le journal sur un seul type à la fois et indiquent chacune le total des événements de la session.

### 📁 Activité des fichiers — ce que l’agent a fait à vos fichiers

![Activité des fichiers](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/file-activity.png)

Une ligne par fichier touché, lu, écrit ou recherché, agrégée jusqu’à l’étape choisie sur le graphique de la chronologie :

- **Compteurs par objectif** avec des puces d’en-tête servant aussi de filtres (**Lus / Écrits / Recherchés / Images**) et un champ de recherche par chemin.
- **Deltas de lignes** — chaque appel `edit`/`write` apporte son empreinte estimée `+ajoutées / −supprimées`, par fichier et au total.
- **Tous les modes comptent** — les outils natifs, `str_replace_editor` du préréglage Minimal et les appels imbriqués dans les programmes PTC `run_code` sont tous regroupés dans les lignes par outil.
- **Les recherches aboutissent à de vrais fichiers** — les fichiers correspondants obtiennent leurs propres lignes d’opérations avec le nombre d’occurrences.
- **Cliquez sur une ligne** pour développer son journal complet des opérations ; chaque opération ouvre directement le résultat exact de l’outil dans le navigateur de contexte.
- **Cliquez sur un nom de fichier** pour ouvrir son aperçu dans la barre latérale droite, exactement comme le fait la barre latérale Fichiers intégrée : même visionneuse et même comportement d’un onglet par fichier. Sur un harness sans cette colonne, le nom ouvre le fichier sur votre système comme auparavant.

### 🖥️ Exécutions de commandes — ce que l’agent a exécuté

![Exécutions de commandes](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/command-executions.png)

Chaque exécution shell ou de code avec son statut, sa durée réelle et son repère d’étape, ainsi qu’un résumé de session, des raccourcis vers les points à examiner et un classement des programmes. Les faits à examiner et le classement portent sur toute la session tandis que les puces de recherche et de statut restreignent la liste. Chaque clic sur le rail inscrit son angle de vue dans le champ de recherche : cliquer sur un programme renseigne et met en évidence ce programme, et cliquer de nouveau efface les deux, de sorte que le champ indique toujours ce qui filtre la liste.

## 🚢 L’onglet Flotte

Ouvrez n’importe quelle session et cliquez sur l’onglet **Flotte** (à droite de **Contexte**) — la famille d’agents sur une page dédiée : une bande de résumé, la carte **Chronologie de la flotte**, les cartes **Réseau d’agents** et **Collaboration entre agents**, puis **Tâches d’équipe** et **Inspection des événements**.

![La page Flotte d’une équipe de six agents : résumé de la flotte, chronologie de la flotte, réseau d’agents, collaboration entre agents, tâches d’équipe et inspection des événements](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/fleet-overview.png)

La bande de résumé compte les agents, les agents en cours, les éléments de travail et les messages. Choisir un agent dans le graphe ou dans une voie restreint la vue de collaboration à cet agent : la page répond pour un membre à la fois.

### 📈 Chronologie de la flotte — croissance et dépense au même endroit

![Chronologie de la flotte : le graphique de gauche montre le contexte ajouté de l’agent actuel et des autres agents empilés, et le registre de droite le total des tokens utilisés par agent](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/fleet-context-increment.png)

La carte du haut associe la croissance du contexte de la famille à la quantité de tokens utilisée par chaque agent :

- **Contexte ajouté, pas usage facturé** — le graphique de gauche trace la hausse du contexte du prompt de chaque requête par rapport à la précédente (la première compte en entier ; les baisses dues à la compaction sont ignorées). L’agent actuel occupe la piste supérieure et les autres s’empilent en dessous ; les libellés totalisent les ajouts, les étapes et le pic d’un seul créneau de chaque côté.
- **Temps actif partagé** — l’axe X suit l’union des intervalles de pas actifs de tous les agents, compte une seule fois le temps simultané et retire les plages où toute la famille est inactive ; les plages très longues regroupent plusieurs minutes en créneaux plus grands.
- **Registre d’usage par défaut** — le registre de droite liste l’usage total des tokens par agent selon la même base que les cartes du Réseau d’agents (le contexte est recompté à chaque requête, sortie et cache inclus). Survolez un créneau pour que le registre passe au contexte ajouté de ce créneau ; cliquez pour l’épingler, cliquez à nouveau pour revenir.
- **Événements et sélection liés** — les drapeaux de délégation et de rapport de la chronologie ouvrent l’événement correspondant ; les puces de vague ciblent les agents d’une même vague de délégation. Cliquer sur une ligne du registre ou sur une couche empilée sélectionne cet agent dans toute la page Flotte. En cas d’échec d’actualisation, les dernières données sont conservées et Réessayer est proposé ; si seul l’agent actuel est présent, les pistes des autres se replient.

### 🕸 Réseau d’agents — le portrait de famille

L’agent actuel, ses parents et chaque sous-agent — une carte par agent : son titre, la taille du contexte en direct et l’occupation de la fenêtre, une barre de composition, et depuis combien de temps il tourne et combien d’étapes il a faites. Les arêtes partent de chaque parent dans la couleur du lignage — survolez une carte pour éclairer toute sa chaîne et lire la répartition complète dans la bande de détails ; cliquez sur un nœud pour le mettre en évidence. Les agents en cours respirent avec une pulsation verte sur leur arête entrante et font tourner le propre indicateur rotatif du harness à côté de leur titre, qui se stabilise sur le même point vert que la liste de sous-agents de l’en-tête une fois le travail terminé ; les panneaux étroits replient la famille en lignes ordonnées — jamais de barre de défilement horizontale.

### 🛰 Collaboration entre agents — la famille sur une seule chronologie

Chaque agent reçoit une voie sur une même chronologie : messages entre agents, repères de tâches d’équipe et enregistrements de délégation, les voies calmes se repliant derrière un bouton. Les numéros de tâche identifient une tâche d’une voie à l’autre — des numéros répétés désignent la même tâche — et le survol relie les enregistrements qui vont ensemble. **Earliest / Latest** inverse l’ordre, le champ de recherche resserre les voies, et un clic sur une tâche filtre la chronologie et la révèle.

### ✅ Tâches d’équipe — qui fait quoi

Le tableau **Tâches d’équipe** réunit les tâches d’équipe et les délégations aux sous-agents — groupes par propriétaire, filtres de statut (Toutes / En cours / En attente / Terminées) et liens de blocage qui allument toute la chaîne de prérequis quand vous ciblez une tâche. Chaque carte porte son propriétaire, son brief, ses portées d’écriture et sa réponse finale ; cliquez sur une tâche pour ouvrir sa description complète sur place, brute ou rendue.

### 📡 Inspection des événements — qui a dit quoi à qui

La carte **Inspection des événements** lit automatiquement les journaux de session de la famille — aucune étape d’analyse. Messages, rapports et enregistrements de délégation se filtrent en un seul flux : sélectionnez un nœud de la chronologie ou un enregistrement du flux pour voir l’enregistrement complet — le journal de session d’origine et sa séquence, un avis lorsque le runtime a écrit le règlement plutôt que l’enfant, le rapport de clôture complet (avec son résultat structuré ou son diagnostic), et des cartes de participants qui ouvrent le chat de cet agent dans la barre latérale ou la vue complète. Filtrez par type ou texte, et la sélection d’agent partagée resserre tout le hub.

Le panneau **Contexte** de la barre latérale droite conserve la même carte en ligne, pour que la famille reste à un clic pendant la lecture du chat. Vous ne voulez pas de l’onglet ? Désactivez **Onglet Flotte** dans la carte de préférences — la carte continue de vivre dans ce panneau, et la cellule famille de l’onglet Contexte l’y ouvre dès qu’une barre latérale est disponible.

## ⌨️ Commande `/context`

Saisissez `/context`, ou choisissez-la dans le menu `/`, puis appuyez sur Entrée :

![Menu slash avec la commande context](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/context-command-entry.png)

Une boîte de dialogue centrée s’ouvre avec la carte **Composition actuelle** et le **navigateur de contexte** : même barre de composition, sélecteur par étape et badges de comparaison `par rapport au tour précédent` que dans l’onglet :

![La fenêtre modale /context](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/context-command.png)

## ⚙️ Paramètres

La carte de préférences **Contexte** contient les paramètres de ce plugin propres à chaque utilisateur : **entrée du panneau Contexte**, onglet de conversation **Contexte**, panneau de la barre latérale droite, les deux ou Masquer pour aucun, le lien de la ligne de réponse suivant ce choix ; interrupteur Afficher/Masquer propre à l’onglet **Flotte**, que l’entrée du panneau ne bloque jamais ; interrupteur Afficher/Masquer de la **Carte de contexte** du panneau de session, désactivé, le panneau n’affiche alors aucune carte de contexte, le lien de la ligne de réponse, l’onglet et `/context` restant inchangés ; plage par défaut d’**Analyse du contexte**, Aujourd’hui / 7 derniers jours / 30 derniers jours, avec 30 derniers jours par défaut, la sélection d’un préréglage sur la page mettant à jour cette valeur ; granularité de la chronologie, Étape/Tour ; mode de la chronologie, Total/Delta ; métrique par défaut de la chronologie, Durée / Vitesse de sortie / Taux de succès du cache / vide, Durée par défaut ; seuil d’étapes pour la vue d’ensemble automatique de la chronologie ; base de comparaison du navigateur de contexte ; tri des outils et de l’activité des fichiers ; et interrupteur Afficher/Masquer d’Analyse du contexte. Elle se trouve sur la page **Plugins** : entrée **Plugins** de la barre latérale → page du bundle **dsh-context** → section **Configuration**, la carte étant fournie par le formulaire de configuration actif de l’entrée. L’option **Source du solde** choisit si la pastille affiche le **solde du compte DeepSeek** ou le **solde de l’API DeepSeek** (le compte par défaut) ; une source illisible n’est pas affichée. L’option **Flotte · Filtre par défaut du réseau d’agents** détermine si le filtre du réseau d’agents de l’onglet Flotte s’ouvre sur **Tous** ou **En cours** (Tous par défaut).

Les lignes **Invite système · Préfixe / Suffixe** contiennent du texte libre ajouté au tout début ou à la toute fin de l’invite système de chaque session, pour tous les agents, sous-agents inclus : une personnalité ou une règle de comportement propre au déploiement, intégrée à l’assemblage d’invite du harness. Les modifications s’appliquent à partir du tour suivant ; laissez une ligne vide pour la désactiver.

Les boutons de préréglage d’Analyse du contexte enregistrent le choix comme valeur par défaut ; tous les autres interrupteurs des graphiques et des cartes restent propres à la vue et n’écrasent jamais la préférence enregistrée.

![La carte des paramètres de Contexte](https://cdn.jsdelivr.net/gh/bowenliang123/dsh-context@main/docs/settings.png)

## Bon à savoir

- **Empreinte du cache** — le plugin n’enregistre dans le cache de projection de dsh qu’un résumé compact par session : composition, compteurs, coût et durée, informations sur le modèle. Les détails volumineux par événement, textes de surface, répartitions des requêtes, opérations sur les fichiers, programmes de commandes et plages, sont reconstitués à partir du journal durable lorsqu’un panneau en a besoin, afin que le cache reste petit même sur les longues sessions. Les vues détaillées chargent par pages l’historique complet des requêtes, tours, événements, nœuds de surface, archives, opérations sur fichiers, commandes et plages depuis le journal durable, collection par collection à l’ouverture de sa carte.
- **Estimations et valeurs réelles** — les chiffres par catégorie utilisent l’heuristique de densité fixe de dsh, la même que son compteur de tokens intégré ; les détails de chronologie fixés affichent à côté les valeurs réelles signalées par le fournisseur, et la carte Tokens associe ses parts de composition estimées avec ≈ au total facturé exact du fournisseur.
- **Compatibilité** — fonctionne avec `@deepseek-ai/dsh` à partir de **0.2.0-rc.2**, les lignes `0.2.0` et `0.2.1` étant vérifiées sur leurs versions rc.2, la ligne `0.2.2` sur sa version rc.1, la ligne `0.3.0` sur `0.3.0-rc.5` et la ligne `0.4.0` sur `0.4.0-rc.1`, avec la génération V4 du journal de session, à partir d’un seul chemin de code guidé par la structure. La matrice par version et sa méthode de vérification : [docs/compatibility.md](docs/compatibility.md).
- **I18n** — interface en 简体中文, English, 日本語, Español, Français, Deutsch, Русский et Português (le changement de langue nécessite dsh 0.2.2+ ; les lignes prises en charge antérieures n’offrent que le chinois et l’anglais).

## Vous aimez ?

Si `dsh-context` vous a aidé à comprendre ce que votre agent emporte avec lui, une ⭐ sur [GitHub](https://github.com/bowenliang123/dsh-context) serait très appréciée ; les tickets et les PR sont également les bienvenus !

## Licence

[Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0)
