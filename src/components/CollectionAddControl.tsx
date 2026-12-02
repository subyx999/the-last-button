import type { MovieCollection } from '../types'

interface CollectionAddControlProps {
  collections: MovieCollection[]
  targetId: string
  busy: boolean
  loading: boolean
  error?: string
  showTargetSelector?: boolean
  showAddButton?: boolean
  onTargetChange: (id: string) => void
  onAdd?: () => void
  onCreate: () => void
}

export default function CollectionAddControl({
  collections,
  targetId,
  busy,
  loading,
  error,
  showTargetSelector = true,
  showAddButton = true,
  onTargetChange,
  onAdd,
  onCreate,
}: CollectionAddControlProps) {
  if (loading) return <p className="collection-add-status" role="status">LOADING YOUR COLLECTIONS…</p>
  if (error) return <p className="collection-add-status is-error" role="alert">{error}</p>
  if (!collections.length) {
    return <button className="collection-add-create" type="button" onClick={onCreate}>MAKE A COLLECTION FIRST ↗</button>
  }

  return (
    <div className="collection-add-control">
      {showTargetSelector && <>
        <label htmlFor="collection-add-target">ADD TO COLLECTION</label>
        <select id="collection-add-target" value={targetId || collections[0].id} onChange={(event) => onTargetChange(event.target.value)} disabled={busy}>
          {collections.map((collection) => <option key={collection.id} value={collection.id}>{collection.name}</option>)}
        </select>
      </>}
      {showAddButton && <button className="collection-add-submit" type="button" onClick={onAdd} disabled={busy}>
        {busy ? 'ADDING…' : 'ADD TO LIST +'}
      </button>}
    </div>
  )
}
