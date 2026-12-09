import { StatText } from './StatText'
import { useState } from 'react'
import { coinAmounts, moneyTextParts, type Coin } from '../domain/money'
import { nativeUiArtwork } from '../catalog/sprites'

const COIN_URLS: Readonly<Record<Coin, string | undefined>> = Object.freeze({ gold: nativeUiArtwork('goldCoin')?.url, silver: nativeUiArtwork('silverCoin')?.url, copper: nativeUiArtwork('copperCoin')?.url })
const COIN_ICON_WIDTH = 12
const COIN_ICON_HEIGHT = 14

function CoinIcon({ coin, hasLabel }: { coin: Coin; hasLabel: boolean }) {
  const [failed, setFailed] = useState(false)
  const url = COIN_URLS[coin]
  if (failed || !url) return hasLabel ? null : <span className="money-coin__fallback">{coin}</span>
  return <img alt="" draggable={false} height={COIN_ICON_HEIGHT} onError={() => setFailed(true)} src={url} width={COIN_ICON_WIDTH}/>
}

export function Money({ copper, showUnits = false }: { copper: number; showUnits?: boolean }) {
  const coins = coinAmounts(copper)
  const label = coins.map(({ coin, amount }) => `${amount} ${coin}`).join(', ')
  return <span aria-label={label} className="money-amount" role="img" title={showUnits ? `${copper.toLocaleString('en-US')} copper` : label}>{coins.map(({ coin, amount }) => <span aria-hidden="true" className="money-coin" data-coin={coin} key={coin}>{amount}{showUnits && ` ${coin}`}<CoinIcon coin={coin} hasLabel={showUnits}/></span>)}</span>
}

export function MoneyText({ children, stats = false }: { children: string; stats?: boolean }) {
  return <>{moneyTextParts(children).map((part, index) => {
    if (part.kind !== 'text') return <Money copper={part.copper} key={index}/>
    return stats ? <StatText key={index}>{part.text}</StatText> : part.text
  })}</>
}
