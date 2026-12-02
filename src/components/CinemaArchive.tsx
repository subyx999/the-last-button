import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import type { Movie, MovieCollection, MovieViewing } from '../types'
import { imageUrl, searchMovies } from '../services/tmdb'
import { getMovieViewings } from '../services/watchHistory'
import { profileImageUrl } from '../hooks/useProfile'

export type ArchiveSection = 'overview' | 'watched' | 'diary' | 'reviews' | 'collections' | 'favourites' | 'likes'
type WatchedSort = 'recent' | 'oldest' | 'highest' | 'lowest'

interface CinemaArchiveProps {
  watchedMovies: Movie[]
  watchlistCount: number | string
  ratedCount: number
  averageRating: string
  likedCount: number
  currentStreak: number | string
  bestStreak: number | string
  favorites: Movie[]
  likedMovies: Movie[]
  collections: MovieCollection[]
  section: ArchiveSection
  onSectionChange: (section: ArchiveSection) => void
  loading: boolean
  collectionsLoading: boolean
  collectionsError: string
  collectionsSaveError: string
  onSaveCollections: (collections: MovieCollection[]) => Promise<boolean>
  onSaveCollectionCover: (collectionId: string, file?: File) => Promise<boolean>
  onOpenMovie: (movie: Movie) => void
  onOpenWatchedMovie: (movie: Movie, viewingId?: string) => void
  onOpenWatched: () => void
  onToggleLike: (movie: Movie) => void
  likedMovieIdsPending: Set<number>
}

function parsedDate(value?: string) {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

const SECTIONS: Array<{ id: ArchiveSection; label: string }> = [
  { id: 'overview', label: 'OVERVIEW' },
  { id: 'watched', label: 'WATCHED FILMS' },
  { id: 'diary', label: 'DIARY' },
  { id: 'reviews', label: 'REVIEWS' },
  { id: 'collections', label: 'COLLECTIONS' },
  { id: 'likes', label: 'LIKES' },
]

function yearOf(movie: Movie) {
  return movie.release_date?.slice(0, 4) || 'YEAR UNKNOWN'
}

function watchedDate(movie: Movie) {
  const date = parsedDate(movie.watched_at)
  return date ? new Intl.DateTimeFormat('en', { day: '2-digit', month: 'short', year: 'numeric' }).format(date) : ''
}

function watchedDateLabel(value?: string) {
  const date = parsedDate(value)
  return date ? new Intl.DateTimeFormat('en', { day: '2-digit', month: 'short', year: 'numeric' }).format(date) : 'DATE NOT RECORDED'
}

function poster(movie: Movie, onOpen: (movie: Movie) => void, className = '') {
  return (
    <button className={`archive-poster ${className}`} type="button" onClick={() => onOpen(movie)} aria-label={`Open ${movie.title}`}>
      {movie.poster_path
        ? <img src={imageUrl(movie.poster_path)} alt="" loading="lazy" decoding="async" />
        : <span className="archive-poster-empty">NO<br />IMAGE</span>}
    </button>
  )
}

export default function CinemaArchive({
  watchedMovies,
  watchlistCount,
  ratedCount,
  averageRating,
  likedCount,
  currentStreak,
  bestStreak,
  favorites,
  likedMovies,
  collections,
  section,
  onSectionChange,
  loading,
  collectionsLoading,
  collectionsError,
  collectionsSaveError,
  onSaveCollections,
  onSaveCollectionCover,
  onOpenMovie,
  onOpenWatchedMovie,
  onOpenWatched,
  onToggleLike,
  likedMovieIdsPending,
}: CinemaArchiveProps) {
  const [sort, setSort] = useState<WatchedSort>('recent')
  const [diarySearch, setDiarySearch] = useState('')
  const [diaryYear, setDiaryYear] = useState('all')
  const [collectionName, setCollectionName] = useState('')
  const [collectionDescription, setCollectionDescription] = useState('')
  const [renameDrafts, setRenameDrafts] = useState<Record<string, string>>({})
  const [descriptionDrafts, setDescriptionDrafts] = useState<Record<string, string>>({})
  const [openedCollectionId, setOpenedCollectionId] = useState('')
  const [movieSearch, setMovieSearch] = useState('')
  const [movieResults, setMovieResults] = useState<Movie[]>([])
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState('')
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const [collectionFeedback, setCollectionFeedback] = useState<{ message: string; isError: boolean } | null>(null)
  const openedCollection = collections.find((collection) => collection.id === openedCollectionId)

  const sortedWatched = useMemo(() => {
    const indexed = watchedMovies.map((movie, index) => ({ movie, index }))
    indexed.sort((left, right) => {
      if (sort === 'highest' || sort === 'lowest') {
        if (left.movie.user_rating == null) return right.movie.user_rating == null ? left.index - right.index : 1
        if (right.movie.user_rating == null) return -1
        const leftRating = left.movie.user_rating
        const rightRating = right.movie.user_rating
        const difference = sort === 'highest' ? rightRating - leftRating : leftRating - rightRating
        return difference || left.index - right.index
      }
      const leftDate = left.movie.watched_at ? Date.parse(left.movie.watched_at) : NaN
      const rightDate = right.movie.watched_at ? Date.parse(right.movie.watched_at) : NaN
      if (Number.isFinite(leftDate) && Number.isFinite(rightDate)) {
        const difference = sort === 'recent' ? rightDate - leftDate : leftDate - rightDate
        return difference || left.index - right.index
      }
      if (Number.isFinite(leftDate)) return -1
      if (Number.isFinite(rightDate)) return 1
      return sort === 'recent' ? left.index - right.index : right.index - left.index
    })
    return indexed.map(({ movie }) => movie)
  }, [sort, watchedMovies])

  const reviews = useMemo(
    () => watchedMovies.flatMap((movie) => getMovieViewings(movie)
      .filter((viewing) => Boolean(viewing.user_review?.trim()))
      .map((viewing) => ({ movie, viewing }))),
    [watchedMovies],
  )

  const diary = useMemo(() => {
    const entries = watchedMovies.flatMap((movie) => getMovieViewings(movie).map((viewing) => ({
      movie,
      viewing,
      date: parsedDate(viewing.watched_at),
    })))
    const datedEntries = entries.filter((entry): entry is typeof entry & { date: Date } => entry.date !== null)
    const years = [...new Set(datedEntries.map(({ date }) => date.getFullYear()))]
      .sort((left, right) => right - left)
    const query = diarySearch.trim().toLocaleLowerCase()
    const matchesSearch = (movie: Movie, viewing: MovieViewing, date?: Date) => !query || [
      movie.title,
      viewing.user_review ?? '',
      yearOf(movie),
      date ? new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric' }).format(date) : '',
    ].some((value) => value.toLocaleLowerCase().includes(query))

    const groups = new Map<string, { label: string; entries: Array<{ movie: Movie; viewing: MovieViewing; date: Date }> }>()
    for (const entry of datedEntries) {
      if (diaryYear !== 'all' && String(entry.date.getFullYear()) !== diaryYear) continue
      if (!matchesSearch(entry.movie, entry.viewing, entry.date)) continue
      const key = `${entry.date.getFullYear()}-${entry.date.getMonth()}`
      const group = groups.get(key) ?? {
        label: new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric' }).format(entry.date),
        entries: [],
      }
      group.entries.push(entry)
      groups.set(key, group)
    }

    const undated = diaryYear === 'all'
      ? entries.filter((entry) => !entry.date && matchesSearch(entry.movie, entry.viewing))
      : []

    return {
      years,
      groups: [...groups.values()]
        .map((group) => ({
          ...group,
          entries: group.entries.sort((left, right) => right.date.getTime() - left.date.getTime()),
        }))
        .sort((left, right) => right.entries[0].date.getTime() - left.entries[0].date.getTime()),
      undated,
      count: [...groups.values()].reduce((total, group) => total + group.entries.length, 0) + undated.length,
    }
  }, [diarySearch, diaryYear, watchedMovies])

  const topRatedMovies = useMemo(
    () => watchedMovies
      .filter((movie): movie is Movie & { user_rating: number } => movie.user_rating !== null && movie.user_rating !== undefined)
      .sort((a, b) => b.user_rating - a.user_rating)
      .slice(0, 3),
    [watchedMovies],
  )

  const favoriteGenres = useMemo(() => {
    const counts = new Map<string, number>()
    for (const movie of watchedMovies) {
      for (const genre of movie.genres ?? []) counts.set(genre.name, (counts.get(genre.name) ?? 0) + 1)
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4)
  }, [watchedMovies])

  useEffect(() => {
    const query = movieSearch.trim()
    if (section !== 'collections' || query.length < 2) {
      setMovieResults([])
      setSearching(false)
      setSearchError('')
      return
    }
    let active = true
    setSearching(true)
    setSearchError('')
    const timer = window.setTimeout(() => {
      searchMovies(query).then((results) => {
        if (active) setMovieResults(results)
      }).catch((cause: unknown) => {
        if (active) setSearchError(cause instanceof Error ? cause.message : 'Could not search movie records.')
      }).finally(() => {
        if (active) setSearching(false)
      })
    }, 280)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [movieSearch, section])

  async function updateCollections(next: MovieCollection[], successMessage: string): Promise<boolean> {
    if (savingRef.current) return false
    if (collectionsError) {
      setCollectionFeedback({ message: collectionsError, isError: true })
      return false
    }
    savingRef.current = true
    setSaving(true)
    setCollectionFeedback(null)
    try {
      const saved = await onSaveCollections(next)
      if (saved && successMessage === 'COLLECTION DELETED.') setOpenedCollectionId('')
      setCollectionFeedback(saved
        ? { message: successMessage, isError: false }
        : { message: collectionsSaveError || 'Collection change could not be saved. Check the profile error above, then try again.', isError: true })
      return saved
    } catch (cause) {
      setCollectionFeedback({
        message: cause instanceof Error ? cause.message : 'Collection change could not be saved.',
        isError: true,
      })
      return false
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  async function createCollection(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (savingRef.current) return
    const name = collectionName.trim()
    if (!name) {
      setCollectionFeedback({ message: 'Give this collection a name before creating it.', isError: true })
      return
    }
    const newCollection: MovieCollection = {
      id: crypto.randomUUID(),
      name,
      description: collectionDescription.trim(),
      movies: [],
    }
    if (await updateCollections([...collections, newCollection], 'COLLECTION CREATED.')) {
      setCollectionName('')
      setCollectionDescription('')
      setOpenedCollectionId(newCollection.id)
    }
  }

  async function addMovie(collection: MovieCollection, movie: Movie) {
    if (collection.movies.some((saved) => saved.id === movie.id)) return
    const next = collections.map((item) => item.id === collection.id
      ? { ...item, movies: [...item.movies, movie] }
      : item)
    await updateCollections(next, `ADDED TO ${collection.name.toUpperCase()}.`)
  }

  async function saveCollectionCover(collectionId: string, file?: File) {
    if (savingRef.current) return
    if (collectionsError) {
      setCollectionFeedback({ message: collectionsError, isError: true })
      return
    }
    savingRef.current = true
    setSaving(true)
    setCollectionFeedback(null)
    try {
      const saved = await onSaveCollectionCover(collectionId, file)
      setCollectionFeedback(saved
        ? { message: 'COLLECTION COVER UPDATED.', isError: false }
        : { message: collectionsSaveError || 'Collection cover could not be saved. Check the profile error above, then try again.', isError: true })
    } catch (cause) {
      setCollectionFeedback({
        message: cause instanceof Error ? cause.message : 'Collection cover could not be saved.',
        isError: true,
      })
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  function collectionArtwork(collection: MovieCollection) {
    if (collection.coverImage) return profileImageUrl(collection.coverImage)
    const coverMovie = collection.movies.find((movie) => movie.id === collection.coverMovieId) ?? collection.movies[0]
    return coverMovie?.backdrop_path
      ? imageUrl(coverMovie.backdrop_path, 'original')
      : coverMovie?.poster_path ? imageUrl(coverMovie.poster_path) : ''
  }

  async function saveCollectionDetails(collection: MovieCollection) {
    const name = (renameDrafts[collection.id] ?? collection.name).trim()
    const description = (descriptionDrafts[collection.id] ?? collection.description ?? '').trim()
    if (!name) {
      setCollectionFeedback({ message: 'A collection needs a title.', isError: true })
      return
    }
    const saved = await updateCollections(collections.map((item) => item.id === collection.id
      ? { ...item, name, description }
      : item), 'COLLECTION DETAILS SAVED.')
    if (saved) {
      setRenameDrafts((drafts) => ({ ...drafts, [collection.id]: name }))
      setDescriptionDrafts((drafts) => ({ ...drafts, [collection.id]: description }))
    }
  }

  function moveMovie(collection: MovieCollection, movieId: number, direction: -1 | 1) {
    const index = collection.movies.findIndex((movie) => movie.id === movieId)
    const destination = index + direction
    if (index < 0 || destination < 0 || destination >= collection.movies.length) return
    const movies = [...collection.movies]
    const [movie] = movies.splice(index, 1)
    movies.splice(destination, 0, movie)
    void updateCollections(collections.map((item) => item.id === collection.id ? { ...item, movies } : item), 'FILM ORDER SAVED.')
  }

  function deleteCollection(collection: MovieCollection) {
    if (window.confirm(`Delete “${collection.name}” and its collection only?`)) {
      void updateCollections(collections.filter((item) => item.id !== collection.id), 'COLLECTION DELETED.')
    }
  }

  return (
    <section className="cinema-archive" aria-label="Personal cinema archive">
      <nav className="archive-navigation" aria-label="Archive sections">
        {SECTIONS.map((item, index) => (
          <button
            type="button"
            className={section === item.id ? 'is-current' : ''}
            key={item.id}
            aria-pressed={section === item.id}
            onClick={() => onSectionChange(item.id)}
          >
            <span>{String(index + 1).padStart(2, '0')}</span>{item.label}
          </button>
        ))}
      </nav>

      {section === 'overview' && (
        <div className="archive-overview">
          <div className="archive-overview-featured">
            <div className="archive-overview-favourites">
              <div className="profile-favorites-heading">
                <div><span className="micro-label">FOUR FILMS THAT STAY</span><h2>The favourites.</h2></div>
                <button className="text-button" type="button" onClick={() => onSectionChange('favourites')}>OPEN CANON ↗</button>
              </div>
              <div className="profile-favorites-grid">
                {favorites.length ? favorites.map((movie) => (
                  <button className="profile-favorite-film" type="button" key={movie.id} onClick={() => onOpenMovie(movie)}>
                    {movie.poster_path ? <img src={imageUrl(movie.poster_path)} alt="" loading="lazy" decoding="async" /> : <span className="profile-favorite-placeholder">NO<br />IMAGE</span>}
                    <span className="profile-favorite-title">{movie.title}</span><span className="profile-favorite-year">{yearOf(movie)}</span>
                  </button>
                )) : <p className="profile-top-films-empty">Choose up to four favourite films in Settings → Make it yours.</p>}
              </div>
            </div>
            <section className="profile-favorites profile-recent-films" aria-labelledby="profile-recent-title">
              <div className="profile-favorites-heading">
                <div>
                  <span className="micro-label">FRESH FROM THE ARCHIVE</span>
                  <h2 id="profile-recent-title">Recently watched.</h2>
                </div>
                <button className="text-button" type="button" onClick={onOpenWatched} disabled={!watchedMovies.length}>OPEN WATCHED ↗</button>
              </div>
              {watchedMovies.length ? (
                <div className="profile-favorites-grid">
                  {watchedMovies.slice(0, 4).map((movie) => (
                    <button className="profile-favorite-film" type="button" key={movie.id} onClick={() => onOpenWatchedMovie(movie)}>
                      {movie.poster_path
                        ? <img src={imageUrl(movie.poster_path)} alt="" loading="lazy" decoding="async" />
                        : <span className="profile-favorite-placeholder">NO<br />IMAGE</span>}
                      <span className="profile-favorite-title">{movie.title}</span>
                      <span className="profile-favorite-year">{yearOf(movie)}</span>
                      {movie.user_rating !== null && movie.user_rating !== undefined && (
                        <span className="profile-favorite-year">{movie.user_rating} / 5 ★</span>
                      )}
                      {getMovieViewings(movie).length > 1 && <span className="profile-favorite-rewatch">↻ REWATCH</span>}
                    </button>
                  ))}
                </div>
              ) : (
                <p className="profile-top-films-empty">Films you mark as watched will appear here.</p>
              )}
            </section>
          </div>
          <header className="archive-section-heading archive-overview-print-heading">
            <span className="micro-label">A RECORD OF YOUR TASTE</span>
            <h2>Your film<br /><em>print.</em></h2>
          </header>
          {loading ? <p className="profile-film-print-loading" role="status">DEVELOPING YOUR ARCHIVE…</p> : (
            <>
              <div className="profile-stat-grid archive-stat-grid">
                <div className="profile-stat"><strong>{watchedMovies.length}</strong><span>FILMS SEEN</span></div>
                <div className="profile-stat"><strong>{watchlistCount}</strong><span>WAITING IN THE WINGS</span></div>
                <div className="profile-stat"><strong>{averageRating}</strong><span>AVG. RATING / 5</span></div>
                <div className="profile-stat"><strong>{ratedCount}</strong><span>FILMS RATED</span></div>
                <div className="profile-stat"><strong>{likedCount}</strong><span>IN YOUR HEART</span></div>
                <div className="profile-stat"><strong>{currentStreak} / {bestStreak}</strong><span>STREAK / BEST</span></div>
              </div>
              <div className="archive-overview-lower">
                <section className="archive-genre-note" aria-labelledby="archive-genres-title">
                  <span className="micro-label">GENRES IN YOUR WATCHED FILE</span>
                  <h3 id="archive-genres-title">Frequent<br /><em>company.</em></h3>
                  {favoriteGenres.length
                    ? <ol>{favoriteGenres.map(([name, count], index) => <li key={name}><span>0{index + 1}</span><strong>{name}</strong><small>{count} {count === 1 ? 'FILM' : 'FILMS'}</small></li>)}</ol>
                    : <p>Genre notes appear when watched film details include them.</p>}
                </section>
                <section className="archive-top-films" aria-labelledby="archive-top-films-title">
                  <span className="micro-label">YOUR HIGHEST-RATED</span>
                  <h3 id="archive-top-films-title">The top<br /><em>three.</em></h3>
                  {topRatedMovies.length ? (
                    <div className="profile-top-films-list">
                      {topRatedMovies.map((movie, index) => (
                          <button className="profile-top-film" type="button" key={movie.id} onClick={() => onOpenMovie(movie)}>
                            {movie.poster_path ? <img src={imageUrl(movie.poster_path)} alt="" loading="lazy" decoding="async" /> : <span className="profile-top-film-placeholder">NO<br />IMAGE</span>}
                            <span className="profile-top-film-copy"><span className="profile-top-film-rank">0{index + 1} / {movie.user_rating} ★</span><strong>{movie.title}</strong><span>{yearOf(movie)}</span></span>
                          </button>
                        ))}
                    </div>
                  ) : <p className="profile-top-films-empty">{watchedMovies.length ? 'Rate a watched film to start your personal top three.' : 'Mark films watched to build your film print.'}</p>}
                </section>
              </div>
            </>
          )}
        </div>
      )}

      {section === 'watched' && (
        <section className="archive-film-section" aria-labelledby="archive-watched-title">
          <header className="archive-section-heading archive-list-heading">
            <div><span className="micro-label">THE VIEWING RECORD / {watchedMovies.length} FILMS</span><h2 id="archive-watched-title">Watched<br /><em>films.</em></h2></div>
            <label className="archive-sort-field" htmlFor="archive-watched-sort"><span>SORT THE FILE</span><select id="archive-watched-sort" value={sort} onChange={(event) => setSort(event.target.value as WatchedSort)}>
              <option value="recent">Recently watched</option><option value="oldest">Oldest watched</option><option value="highest">Highest rated</option><option value="lowest">Lowest rated</option>
            </select></label>
          </header>
          {loading ? <p className="profile-film-print-loading" role="status">OPENING THE WATCHED FILE…</p> : sortedWatched.length ? (
            <div className="archive-film-grid">
              {sortedWatched.map((movie, index) => (
                <article className="archive-film-card" key={movie.id}>
                  {poster(movie, onOpenWatchedMovie)}
                  <span className="archive-film-index">{String(index + 1).padStart(3, '0')} / {yearOf(movie)}</span>
                  <h3><button className="archive-film-title" type="button" onClick={() => onOpenWatchedMovie(movie)}>{movie.title}</button></h3>
                  <p className="archive-film-meta">{movie.user_rating == null ? 'NOT RATED' : `${movie.user_rating} / 5 ★`}{watchedDate(movie) && ` · ${watchedDate(movie)}`}</p>
                  {movie.user_review?.trim() && <p className="archive-film-review">{movie.user_review}</p>}
                </article>
              ))}
            </div>
          ) : <p className="archive-empty">No films filed as watched yet.</p>}
        </section>
      )}

      {section === 'diary' && (
        <section className="archive-film-section archive-diary" aria-labelledby="archive-diary-title">
          <header className="archive-section-heading archive-list-heading archive-diary-heading">
            <div>
              <span className="micro-label">A CHRONOLOGY OF YOUR VIEWINGS / {diary.count} ENTRIES</span>
              <h2 id="archive-diary-title">Film<br /><em>diary.</em></h2>
            </div>
            <div className="archive-diary-filters">
              <label className="archive-diary-search">
                <span>SEARCH THE DIARY</span>
                <input
                  type="search"
                  value={diarySearch}
                  onChange={(event) => setDiarySearch(event.target.value)}
                  placeholder="Title, note, or year…"
                />
              </label>
              <label className="archive-sort-field" htmlFor="archive-diary-year">
                <span>WATCHED IN</span>
                <select id="archive-diary-year" value={diaryYear} onChange={(event) => setDiaryYear(event.target.value)}>
                  <option value="all">All years</option>
                  {diary.years.map((year) => <option key={year} value={year}>{year}</option>)}
                </select>
              </label>
            </div>
          </header>
          {loading ? <p className="profile-film-print-loading" role="status">TURNING THE PAGES…</p> : diary.count ? (
            <div className="archive-diary-timeline">
              {diary.groups.map((group) => (
                <section className="archive-diary-month" key={group.label} aria-label={group.label}>
                  <header className="archive-diary-month-heading">
                    <h3>{group.label}</h3>
                    <span>{String(group.entries.length).padStart(2, '0')} {group.entries.length === 1 ? 'FILM' : 'FILMS'}</span>
                  </header>
                  <div className="archive-diary-entries">
                    {group.entries.map(({ movie, viewing, date }, index) => (
                      <button
                        className="archive-diary-entry"
                        type="button"
                        key={viewing.id}
                        onClick={() => onOpenWatchedMovie(movie, viewing.id)}
                        aria-label={`Open ${movie.title} in your archive`}
                      >
                        <span className="archive-diary-poster" aria-hidden="true">
                          {movie.poster_path
                            ? <img src={imageUrl(movie.poster_path)} alt="" loading="lazy" decoding="async" />
                            : <span>NO<br />IMAGE</span>}
                        </span>
                        <span className="archive-diary-copy">
                          <span className="archive-diary-index">FILE / {String(index + 1).padStart(3, '0')} · {yearOf(movie)}</span>
                          <strong className="archive-diary-title">{movie.title}</strong>
                          <span className="archive-diary-meta">
                            {new Intl.DateTimeFormat('en', { day: '2-digit', month: 'long', year: 'numeric' }).format(date)}
                            <span aria-hidden="true"> / </span>
                            {viewing.user_rating == null ? 'NOT RATED' : `${viewing.user_rating} / 5 ★`}
                            {viewing.is_rewatch && <span className="archive-diary-rewatch"> · ↻ REWATCH</span>}
                          </span>
                          <span className={`archive-diary-note${viewing.user_review?.trim() ? '' : ' is-empty'}`}>
                            {viewing.user_review?.trim() || 'NO PERSONAL NOTE FILED'}
                          </span>
                        </span>
                        <span className="archive-diary-open" aria-hidden="true">↗</span>
                      </button>
                    ))}
                  </div>
                </section>
              ))}
              {diary.undated.length > 0 && (
                <section className="archive-diary-month archive-diary-undated" aria-label="Undated films">
                  <header className="archive-diary-month-heading">
                    <h3>Undated</h3>
                    <span>{String(diary.undated.length).padStart(2, '0')} {diary.undated.length === 1 ? 'FILM' : 'FILMS'}</span>
                  </header>
                  <div className="archive-diary-entries">
                    {diary.undated.map(({ movie, viewing }, index) => (
                      <button
                        className="archive-diary-entry"
                        type="button"
                        key={viewing.id}
                        onClick={() => onOpenWatchedMovie(movie, viewing.id)}
                        aria-label={`Open ${movie.title} in your archive`}
                      >
                        <span className="archive-diary-poster" aria-hidden="true">
                          {movie.poster_path
                            ? <img src={imageUrl(movie.poster_path)} alt="" loading="lazy" decoding="async" />
                            : <span>NO<br />IMAGE</span>}
                        </span>
                        <span className="archive-diary-copy">
                          <span className="archive-diary-index">FILE / {String(index + 1).padStart(3, '0')} · {yearOf(movie)}</span>
                          <strong className="archive-diary-title">{movie.title}</strong>
                          <span className="archive-diary-meta">
                            WATCH DATE NOT RECORDED
                            <span aria-hidden="true"> / </span>
                            {viewing.user_rating == null ? 'NOT RATED' : `${viewing.user_rating} / 5 ★`}
                            {viewing.is_rewatch && <span className="archive-diary-rewatch"> · ↻ REWATCH</span>}
                          </span>
                          <span className={`archive-diary-note${viewing.user_review?.trim() ? '' : ' is-empty'}`}>
                            {viewing.user_review?.trim() || 'NO PERSONAL NOTE FILED'}
                          </span>
                        </span>
                        <span className="archive-diary-open" aria-hidden="true">↗</span>
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </div>
          ) : <p className="archive-empty">No watched films match these diary filters.</p>}
        </section>
      )}

      {section === 'reviews' && (
        <section className="archive-film-section" aria-labelledby="archive-reviews-title">
          <header className="archive-section-heading"><span className="micro-label">NOTES LEFT AFTER THE CREDITS / {reviews.length}</span><h2 id="archive-reviews-title">Personal<br /><em>reviews.</em></h2></header>
          {loading ? <p className="profile-film-print-loading" role="status">GATHERING YOUR NOTES…</p> : reviews.length ? (
            <div className="archive-reviews-list">
              {reviews.map(({ movie, viewing }, index) => (
                <article className="archive-review-card" key={viewing.id}>
                  {poster(movie, () => onOpenWatchedMovie(movie, viewing.id))}
                  <div className="archive-review-copy">
                    <span className="archive-film-index">NOTE / {String(index + 1).padStart(3, '0')}</span>
                    <button className="archive-review-title" type="button" onClick={() => onOpenWatchedMovie(movie, viewing.id)}>{movie.title} <span>{yearOf(movie)}</span></button>
                    <p className="archive-review-meta">{viewing.user_rating == null ? 'NOT RATED' : `${viewing.user_rating} / 5 ★`} · {parsedDate(viewing.watched_at) ? 'WATCHED ' : ''}{watchedDateLabel(viewing.watched_at)}{viewing.is_rewatch ? ' · REWATCH' : ''}</p>
                    <p className="archive-review-text">{viewing.user_review}</p>
                  </div>
                </article>
              ))}
            </div>
          ) : <p className="archive-empty">Your film notes will appear here after you write a review from a viewing log.</p>}
        </section>
      )}

      {section === 'collections' && (
        <section className="archive-collections" aria-labelledby="archive-collections-title">
          <header className="archive-section-heading">
            <span className="micro-label">CURATED BY YOU / NO RULES BUT YOURS</span>
            <h2 id="archive-collections-title">Personal<br /><em>collections.</em></h2>
          </header>
          {collectionFeedback && <p className={collectionFeedback.isError ? 'settings-inline-error' : 'settings-inline-status'} role={collectionFeedback.isError ? 'alert' : 'status'}>{collectionFeedback.isError && collectionsSaveError ? collectionsSaveError : collectionFeedback.message}</p>}

          {!openedCollection ? (
            <>
              <form className="archive-create-collection" onSubmit={createCollection}>
                <label htmlFor="new-collection-name">START A NEW FILM LIST</label>
                <input id="new-collection-name" value={collectionName} onChange={(event) => setCollectionName(event.target.value)} maxLength={60} placeholder="Rainy day cinema…" disabled={collectionsLoading || saving} required />
                <textarea id="new-collection-description" aria-label="Collection description" value={collectionDescription} onChange={(event) => setCollectionDescription(event.target.value)} maxLength={500} placeholder="A note on the films that belong together…" disabled={collectionsLoading || saving} rows={2} />
                <button className="button button-dark" type="submit" disabled={collectionsLoading || saving}>{saving ? 'SAVING LIST…' : 'CREATE FILM LIST'}</button>
              </form>

              {collections.length ? (
                <div className="archive-collection-library">
                  {collections.map((collection, index) => {
                    const artwork = collectionArtwork(collection)
                    return (
                      <article className="archive-collection-entry" key={collection.id}>
                        <button className="archive-collection-entry-cover" type="button" onClick={() => setOpenedCollectionId(collection.id)} aria-label={`Open ${collection.name}`}>
                          {artwork ? <img src={artwork} alt="" loading="lazy" /> : <span>NO COVER<br />ON FILE</span>}
                          <span className="archive-collection-entry-index">LIST / {String(index + 1).padStart(2, '0')}</span>
                        </button>
                        <div className="archive-collection-entry-copy">
                          <span className="micro-label">{collection.movies.length} {collection.movies.length === 1 ? 'FILM' : 'FILMS'}</span>
                          <button className="archive-collection-entry-title" type="button" onClick={() => setOpenedCollectionId(collection.id)}>{collection.name}</button>
                          <p>{collection.description || 'A personal film list, still taking shape.'}</p>
                          <button className="text-button" type="button" onClick={() => setOpenedCollectionId(collection.id)}>OPEN THE LIST ↗</button>
                        </div>
                      </article>
                    )
                  })}
                </div>
              ) : <p className="archive-collection-empty-state">Your film lists begin here. Give one a name, then gather the films that belong together.</p>}
            </>
          ) : (
            <section className="archive-collection-detail" aria-labelledby="archive-collection-detail-title">
              <button className="back-link archive-collection-back" type="button" onClick={() => setOpenedCollectionId('')}>← ALL COLLECTIONS</button>
              <div className="archive-collection-cover">
                {collectionArtwork(openedCollection) ? <img src={collectionArtwork(openedCollection)} alt="" /> : <div className="archive-collection-cover-empty">NO COVER<br />ON FILE</div>}
                <div><span className="micro-label">PERSONAL FILM LIST / {openedCollection.movies.length} FILMS</span><h3 id="archive-collection-detail-title">{openedCollection.name}</h3><p>{openedCollection.description || 'A personal collection of films.'}</p></div>
              </div>

              <div className="archive-collection-detail-tools">
                <section className="archive-collection-edit" aria-label="Edit collection details">
                  <label htmlFor={`collection-name-${openedCollection.id}`}>TITLE</label>
                  <input id={`collection-name-${openedCollection.id}`} value={renameDrafts[openedCollection.id] ?? openedCollection.name} maxLength={60} disabled={collectionsLoading || saving} onChange={(event) => setRenameDrafts((drafts) => ({ ...drafts, [openedCollection.id]: event.target.value }))} />
                  <label htmlFor={`collection-description-${openedCollection.id}`}>DESCRIPTION</label>
                  <textarea id={`collection-description-${openedCollection.id}`} value={descriptionDrafts[openedCollection.id] ?? openedCollection.description ?? ''} maxLength={500} rows={3} disabled={collectionsLoading || saving} onChange={(event) => setDescriptionDrafts((drafts) => ({ ...drafts, [openedCollection.id]: event.target.value }))} />
                  <button className="text-button" type="button" disabled={collectionsLoading || saving} onClick={() => { void saveCollectionDetails(openedCollection) }}>SAVE DETAILS</button>
                  <label htmlFor={`collection-cover-movie-${openedCollection.id}`}>COVER FILM</label>
                  <select id={`collection-cover-movie-${openedCollection.id}`} value={openedCollection.coverMovieId?.toString() ?? ''} disabled={collectionsLoading || saving || !openedCollection.movies.length} onChange={(event) => {
                    const coverMovieId = event.target.value ? Number(event.target.value) : undefined
                    void updateCollections(collections.map((item) => item.id === openedCollection.id
                      ? { ...item, coverMovieId, coverImage: '' }
                      : item), 'COLLECTION COVER UPDATED.')
                  }}>
                    <option value="">AUTOMATIC / FIRST FILM</option>
                    {openedCollection.movies.map((movie) => <option key={movie.id} value={movie.id}>{movie.title}</option>)}
                  </select>
                  <label htmlFor={`collection-cover-image-${openedCollection.id}`}>OR UPLOAD A COVER IMAGE</label>
                  <input id={`collection-cover-image-${openedCollection.id}`} className="archive-collection-file" type="file" accept="image/*" disabled={collectionsLoading || saving} onChange={(event) => {
                    const file = event.currentTarget.files?.[0]
                    event.currentTarget.value = ''
                    if (file) void saveCollectionCover(openedCollection.id, file)
                  }} />
                  {openedCollection.coverImage && <button className="text-button archive-collection-clear-cover" type="button" disabled={collectionsLoading || saving} onClick={() => { void saveCollectionCover(openedCollection.id) }}>USE FILM COVER INSTEAD</button>}
                  <button className="text-button archive-collection-delete" type="button" disabled={collectionsLoading || saving} onClick={() => deleteCollection(openedCollection)}>DELETE THIS LIST ×</button>
                </section>

                <section className="archive-collection-add" aria-label="Add films to collection">
                  <label htmlFor="collection-movie-search">FIND A FILM TO FILE</label>
                  <input className="archive-collection-search" id="collection-movie-search" type="search" value={movieSearch} onChange={(event) => setMovieSearch(event.target.value)} placeholder="Search the movie archive…" disabled={collectionsLoading || saving} />
                  {searching && <p className="settings-inline-status" role="status">SEARCHING TMDB…</p>}
                  {searchError && <p className="settings-inline-error" role="alert">{searchError}</p>}
                  {!searching && movieResults.length > 0 && (
                    <div className="archive-collection-search-results">
                      {movieResults.map((movie) => {
                        const alreadyAdded = openedCollection.movies.some((saved) => saved.id === movie.id)
                        return <button type="button" className="archive-collection-search-result" key={movie.id} disabled={collectionsLoading || saving || alreadyAdded} onClick={() => { void addMovie(openedCollection, movie) }}>
                          {movie.poster_path ? <img src={imageUrl(movie.poster_path)} alt="" loading="lazy" /> : <span className="archive-poster-empty">NO<br />IMAGE</span>}
                          <span><strong>{movie.title}</strong><small>{yearOf(movie)}</small></span><span>{alreadyAdded ? 'FILED' : 'ADD +'}</span>
                        </button>
                      })}
                    </div>
                  )}
                </section>
              </div>

              <div className="archive-collection-film-heading"><span className="micro-label">THE FILMS / {openedCollection.movies.length}</span><span>MOVE EACH FILM TO SHAPE THE ORDER</span></div>
              {openedCollection.movies.length ? (
                <div className="archive-collection-films">
                  {openedCollection.movies.map((movie, index) => (
                    <article className="archive-collection-film" key={movie.id}>
                      {poster(movie, onOpenMovie)}
                      <span className="archive-film-index">{String(index + 1).padStart(2, '0')} / {yearOf(movie)}</span>
                      <button className="archive-collection-film-title" type="button" onClick={() => onOpenMovie(movie)}>{movie.title}</button>
                      <span className="archive-collection-film-meta">{movie.genres?.slice(0, 2).map((genre) => genre.name).join(' / ') || (movie.vote_average ? `${movie.vote_average.toFixed(1)} / 10` : 'FILM RECORD')}</span>
                      <div className="archive-collection-film-actions">
                        <button className="text-button" type="button" aria-label={`Move ${movie.title} up`} disabled={collectionsLoading || saving || index === 0} onClick={() => moveMovie(openedCollection, movie.id, -1)}>↑ UP</button>
                        <button className="text-button" type="button" aria-label={`Move ${movie.title} down`} disabled={collectionsLoading || saving || index === openedCollection.movies.length - 1} onClick={() => moveMovie(openedCollection, movie.id, 1)}>↓ DOWN</button>
                        <button className="text-button archive-collection-delete" type="button" disabled={collectionsLoading || saving} onClick={() => void updateCollections(collections.map((item) => item.id === openedCollection.id
                          ? { ...item, movies: item.movies.filter((saved) => saved.id !== movie.id) }
                          : item), 'FILM REMOVED FROM COLLECTION.')}>REMOVE ×</button>
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                <div className="archive-collection-empty-state">
                  <span className="micro-label">A LIST IS A BEGINNING</span>
                  <p>No films have been filed here yet. Search a title above or add a film from Discover.</p>
                </div>
              )}
            </section>
          )}
        </section>
      )}

      {section === 'favourites' && (
        <section className="archive-film-section" aria-labelledby="archive-favourites-title">
          <header className="archive-section-heading"><span className="micro-label">FOUR FILMS THAT STAY / {favorites.length} OF 4</span><h2 id="archive-favourites-title">The<br /><em>canon.</em></h2></header>
          {favorites.length ? (
            <div className="profile-favorites-grid archive-canon-grid">
              {favorites.map((movie, index) => (
                <button className="profile-favorite-film" type="button" key={movie.id} onClick={() => onOpenMovie(movie)}>
                  <span className="archive-film-index">0{index + 1} / CANON</span>
                  {movie.poster_path ? <img src={imageUrl(movie.poster_path)} alt="" loading="lazy" decoding="async" /> : <span className="profile-favorite-placeholder">NO<br />IMAGE</span>}
                  <span className="profile-favorite-title">{movie.title}</span><span className="profile-favorite-year">{yearOf(movie)}</span>
                </button>
              ))}
            </div>
          ) : <p className="archive-empty">Choose up to four favourites in Settings → Make it yours.</p>}
        </section>
      )}

      {section === 'likes' && (
        <section className="archive-film-section archive-likes" aria-labelledby="archive-likes-title">
          <header className="archive-section-heading">
            <div><span className="micro-label">THE FILMS THAT STAY WITH YOU / {likedMovies.length} LIKED</span><h2 id="archive-likes-title">The films<br /><em>you love.</em></h2></div>
          </header>
          {loading ? <p className="profile-film-print-loading" role="status">OPENING YOUR LIKES…</p> : likedMovies.length ? (
            <div className="archive-likes-list">
              {likedMovies.map((movie, index) => (
                <article className="archive-like-entry" key={movie.id}>
                  {poster(movie, onOpenMovie, 'archive-like-poster')}
                  <div className="archive-like-copy">
                    <span className="archive-film-index">{String(index + 1).padStart(3, '0')} / LIKED FILM</span>
                    <button className="archive-like-title" type="button" onClick={() => onOpenMovie(movie)}>{movie.title}</button>
                    <p className="archive-like-meta">{yearOf(movie)}{movie.genres?.length ? ` · ${movie.genres.slice(0, 2).map((genre) => genre.name).join(' / ')}` : ''}{movie.vote_average ? ` · ${movie.vote_average.toFixed(1)} / 10` : ''}</p>
                    {movie.overview && <p className="archive-like-overview">{movie.overview}</p>}
                    <button
                      className="archive-like-remove"
                      type="button"
                      aria-label={`Unlike ${movie.title}`}
                      disabled={likedMovieIdsPending.has(movie.id)}
                      onClick={() => onToggleLike(movie)}
                    >
                      {likedMovieIdsPending.has(movie.id) ? 'SAVING…' : '♥  REMOVE FROM LIKES'}
                    </button>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <div className="archive-likes-empty">
              <span className="micro-label">NO FILMS IN THIS FILE YET</span>
              <p>When a film stays with you, mark it with a heart. It will be kept here, whether or not you’ve watched it.</p>
            </div>
          )}
        </section>
      )}
    </section>
  )
}
