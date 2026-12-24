/** Settings › Appearance, last: how large a chat is read, with a few lines of one to see it on. */
import { Heading, Segments } from '../../Settings'
import { CodeBlock } from '../../chat/CodeBlock'
import { READ_SIZES, setReadSize, useReadSize, type ReadSize } from './size'
import '../../styles/chat.css'
import '../../styles/features/reading.css'

const CODE = `const later = from.trains.filter((train) => train.leaves > now)`

export function ReadingSetting() {
  return (
    <>
      <Heading title="Chats" />
      <div className="yl-set__sheet">
        <div className="yl-set__card yl-bg__card">
          <div className="yl-bg__row">
            <span className="yl-set__words">
              <span className="yl-set__label">Text size</span>
            </span>
            <Segments<ReadSize>
              label="Text size"
              value={useReadSize()}
              onChange={setReadSize}
              options={READ_SIZES}
            />
          </div>
          <div className="f-reading" aria-hidden inert>
            <div className="yl-md">
              <p>
                The board shows the next five trains. All <strong>24 tests</strong> pass, see{' '}
                <code>board.ts</code>.
              </p>
              <CodeBlock lang="ts" text={CODE} closed />
            </div>
          </div>
        </div>
      </div>
    </>
  )
}
